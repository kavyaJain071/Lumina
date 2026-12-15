/**
 * Turns one typed request into a result. Holds no UI state, so the path a person
 * actually uses can be tested.
 */
import { AiEditorActionPlan, executeAiEditorCommands, planAiEditorActions } from './aiActionPlanner';
import { getLayerStateSignature, getWorkingLayerCanvas } from './compositor';
import { describeEdits, placeName } from './describe';
import { formatRegionLabel } from './intentParser';
import { AmbiguousRegionError, locateObjects, RegionNotFoundError } from './locate';
import { ConversationalOperationPlan, PlannedOperationItem, planConversationalOperations } from './operationPlanner';
import { refineOperation } from './refine';
import { ResolvedRegionResult, resolveRegionToMask } from './regionResolver';
import { combineSelections } from './selection';
import { tryParseWithSlm } from './slmClient';
import {
  createMaskPreviewDataUrl,
  morphMask,
  runGenerativeEdit,
  runSmartRemovePipeline,
  validateMaskForInpaint,
} from './smartRemove';
import { AiEditOperation, ConversationalSubOperation, DocumentTab, InpaintMode, Layer, RegionSpec } from './types';
import { answerVisualQuestion, isVisualQuestion, VisualContext } from './visualContext';

export interface ConversationContext {
  doc: DocumentTab;
  layer: Layer;
  visualContext: VisualContext | null;
  useLanguageModel: boolean;
  inpaintMode: InpaintMode;
  signal?: AbortSignal;
  onStage?: (stage: string) => void;
}

export interface Removal {
  /** What the thing is called, used to check it is really gone. */
  query?: string;
  label: string;
  mask: Uint8Array;
}

export type PendingAction =
  | { type: 'remove'; targets: Removal[]; selectionMask: Uint8Array; then: PlannedOperationItem[]; command: string }
  | {
      type: 'generate';
      kind: 'replace' | 'add' | 'restyle';
      prompt: string;
      label: string;
      selectionMask: Uint8Array;
      command: string;
    };

type EditTurn = { kind: 'edit'; ops: AiEditOperation[]; text: string; notes: string[]; baseDoc?: DocumentTab };

export type Turn =
  | { kind: 'message'; text: string; isError?: boolean }
  | { kind: 'history'; action: 'undo' | 'redo' }
  | { kind: 'document'; doc: DocumentTab; text: string }
  | EditTurn
  | { kind: 'preview'; text: string; edit: EditTurn }
  | { kind: 'refine'; opId: string; apply: (op: AiEditOperation) => AiEditOperation; text: string }
  | { kind: 'choose'; text: string; choices: { label: string; plan: ConversationalOperationPlan }[] }
  | { kind: 'confirm'; text: string; pending: PendingAction };

const selectionWording = (label: string) => label.replace(/^Current Selection$/i, 'selected area');

function committedEdits(doc: DocumentTab): AiEditOperation[] {
  return (doc.aiOperations ?? []).filter((o) => o.conversational && !o.conversational.isPreview);
}

function withInstance(spec: RegionSpec, query: string, instance: number): RegionSpec {
  if (spec.type === 'combined') {
    return { ...spec, left: withInstance(spec.left, query, instance), right: withInstance(spec.right, query, instance) };
  }
  if (spec.type === 'object') return spec.query === query ? { ...spec, instance } : spec;
  if (spec.type === 'semantic') return spec.target === query ? { ...spec, instance } : spec;
  return spec;
}

function objectQuery(spec: RegionSpec): string | undefined {
  if (spec.type === 'object') return spec.query;
  if (spec.type === 'semantic') return spec.target === 'person' || spec.target === 'face' ? spec.target : undefined;
  return spec.type === 'combined' ? objectQuery(spec.left) : undefined;
}

interface Understood {
  plan: ConversationalOperationPlan;
  editor: AiEditorActionPlan;
  doc: DocumentTab;
  /** The language model that read part of the request, if one did. */
  readBy?: string;
  editorErrors: string[];
  editorDone: string[];
}

/** Reads the request. Layer commands are applied first, so later edits see them. */
async function understand(command: string, context: ConversationContext): Promise<Understood> {
  const editor = planAiEditorActions(command, context.doc);
  let doc = context.doc;
  let editorErrors: string[] = [];
  let editorDone: string[] = [];
  let text = command;
  if (editor.commands.length > 0) {
    const result = executeAiEditorCommands(context.doc, editor.commands);
    doc = result.doc;
    editorErrors = result.errors;
    editorDone = result.executedDescriptions;
    text = editor.remainingAdjustmentClauses.join(', ') || command;
  }
  let plan = planConversationalOperations(text, {
    hasActiveSelection: Boolean(doc.selection?.active),
    previousConversationalOps: committedEdits(doc),
    visualContext: context.visualContext,
  });
  let readBy: string | undefined;

  // The language model reads what the rules could not. It never replaces a plan
  // the rules understood, or a refusal.
  const askModel = (part: string) =>
    tryParseWithSlm(part, context.signal, context.visualContext, committedEdits(doc));
  if (context.useLanguageModel && plan.allowSlmFallback) {
    context.onStage?.('Thinking about your request');
    const result = await askModel(text);
    if (result) {
      plan = result.plan;
      readBy = result.modelId;
    }
  } else if (context.useLanguageModel && plan.unparsed?.length) {
    const operations = [...plan.operations];
    const unparsed: string[] = [];
    for (const clause of plan.unparsed) {
      const result = await askModel(clause);
      if (result) {
        operations.push(...result.plan.operations);
        readBy = result.modelId;
      } else {
        unparsed.push(clause);
      }
    }
    plan = { ...plan, operations, unparsed };
  }
  return { plan, editor, doc, readBy, editorErrors, editorDone };
}

function resolve(region: RegionSpec, doc: DocumentTab, context: ConversationContext): Promise<ResolvedRegionResult> {
  const layer = doc.layers.find((l) => l.id === context.layer.id) ?? context.layer;
  return resolveRegionToMask(
    region,
    getWorkingLayerCanvas(doc, layer),
    getLayerStateSignature(doc, layer.id),
    doc.selection,
    context.signal
  );
}

function problem(err: unknown, plan: ConversationalOperationPlan): Turn {
  if (err instanceof AmbiguousRegionError) {
    return {
      kind: 'choose',
      text: err.message,
      choices: err.choices.map(({ instance, label }) => ({
        label,
        plan: {
          ...plan,
          operations: plan.operations.map((o) => ({ ...o, region: withInstance(o.region, err.query, instance) })),
        },
      })),
    };
  }
  if (err instanceof DOMException && err.name === 'AbortError') throw err;
  const expected = err instanceof RegionNotFoundError;
  return { kind: 'message', text: err instanceof Error ? err.message : 'That edit failed.', isError: !expected };
}

export async function runCommand(command: string, context: ConversationContext): Promise<Turn> {
  if (context.visualContext && isVisualQuestion(command)) {
    return { kind: 'message', text: answerVisualQuestion(command, context.visualContext) };
  }

  const { plan, editor, doc, readBy, editorErrors, editorDone } = await understand(command, context);
  if (editor.commands.length > 0) {
    if (editorErrors.length > 0 && editorDone.length === 0) {
      return { kind: 'message', text: editorErrors.join(' '), isError: true };
    }
    if (editor.remainingAdjustmentClauses.length === 0) {
      return { kind: 'document', doc, text: `Done: ${editorDone.join('; ')}.` };
    }
  }
  const baseDoc = doc === context.doc ? undefined : doc;

  if (plan.action === 'undo' || plan.action === 'redo') return { kind: 'history', action: plan.action };
  if (plan.action === 'clarify') {
    return { kind: 'message', text: plan.clarificationQuestion ?? 'Could you say that another way?' };
  }

  if (plan.action === 'refine_plan' && plan.refinement) {
    const refinement = plan.refinement;
    const target = committedEdits(doc).find((o) => o.id === refinement.targetOpId);
    if (!target) return { kind: 'message', text: 'There is no earlier edit to change yet.' };
    let exclusion: Uint8Array | null = null;
    if (refinement.kind === 'exclude_region' && refinement.excludeRegion) {
      context.onStage?.('Finding the area');
      try {
        exclusion = (await resolve(refinement.excludeRegion, doc, context)).mask;
      } catch (err) {
        return problem(err, plan);
      }
    }
    return {
      kind: 'refine',
      opId: target.id,
      text: `${refinement.summary}.`,
      apply: (op) => refineOperation(op, refinement, exclusion, doc.width, doc.height),
    };
  }

  if (plan.operations.length === 0) {
    return { kind: 'message', text: 'I could not find an edit in that. Try "brighten the sky" or "remove the lamp".' };
  }
  const turn = await executePlan(command, plan, { ...context, doc }, readBy);
  if (turn.kind === 'preview') return { ...turn, edit: { ...turn.edit, baseDoc } };
  // Edits show the reader under Details. A request for confirmation has no card yet.
  if (readBy && turn.kind === 'confirm') return { ...turn, text: `${turn.text} (Read by ${readBy}.)` };
  return turn.kind === 'edit' ? { ...turn, baseDoc } : turn;
}

/** Finds each region and prepares the edit or review for chat. */
export async function executePlan(
  command: string,
  plan: ConversationalOperationPlan,
  context: ConversationContext,
  readBy?: string
): Promise<Turn> {
  const { doc } = context;
  const removals = plan.operations.filter((o) => o.isRemoval);
  const generative = plan.operations.find((o) => o.generative);
  const adjustments = plan.operations.filter((o) => !o.isRemoval && !o.generative);
  try {
    context.onStage?.('Finding the area');
    if (generative?.generative) {
      const { kind, prompt } = generative.generative;
      const needsPainting = generative.region.type === 'global' && generative.region.target === 'current_selection';
      let mask: Uint8Array = new Uint8Array(doc.width * doc.height);
      if (!needsPainting || doc.selection?.active) mask = (await resolve(generative.region, doc, context)).mask;
      if (kind === 'replace') mask = morphMask(mask, doc.width, doc.height, 4);
      const label = generative.label;
      return {
        kind: 'confirm',
        text:
          needsPainting && !doc.selection?.active
            ? `Paint where ${prompt} should go, then press Confirm.`
            : `${label}? Check the highlighted area, then press Confirm.`,
        pending: { type: 'generate', kind, prompt, label, selectionMask: mask, command },
      };
    }

    if (removals.length > 0) {
      const targets: Removal[] = [];
      const union = new Uint8Array(doc.width * doc.height);
      for (const item of removals) {
        const { mask } = await resolve(item.region, doc, context);
        for (let i = 0; i < union.length; i++) if (mask[i] > union[i]) union[i] = mask[i];
        targets.push({ query: objectQuery(item.region), label: selectionWording(item.regionLabel), mask });
      }
      const names = targets.map((t) => placeName(t.label)).join(' and ');
      return {
        kind: 'confirm',
        text: `Remove ${names}? Check the highlighted area, then press Confirm.`,
        pending: { type: 'remove', targets, selectionMask: union, then: adjustments, command },
      };
    }

    const op = await buildToneEdit(command, adjustments, plan.summary, doc, context, readBy);
    if (!op) return { kind: 'message', text: 'That area is empty, so nothing changed.' };
    const edit: EditTurn = {
      kind: 'edit',
      ops: [op],
      text: describeEdits(adjustments),
      notes: (plan.unparsed ?? []).map((part) => `I didn't understand "${part}", so I skipped it.`),
    };
    if (op.conversational?.subOperations?.some((item) => item.operationType === 'preset:Morning Light')) {
      const scopes = op.conversational.regionLabel;
      return { kind: 'preview', text: `Review the Morning Light preview for ${placeName(scopes)}.`, edit };
    }
    return edit;
  } catch (err) {
    return problem(err, plan);
  }
}

async function buildToneEdit(
  command: string,
  items: PlannedOperationItem[],
  summary: string,
  doc: DocumentTab,
  context: ConversationContext,
  readBy?: string
): Promise<AiEditOperation | null> {
  const subOps: ConversationalSubOperation[] = [];
  for (const item of items) {
    const resolved = await resolve(item.region, doc, context);
    const validation = validateMaskForInpaint(resolved.mask, doc.width, doc.height);
    if (!validation.valid) continue;
    subOps.push({
      id: crypto.randomUUID(),
      operationType: item.operationType,
      label: item.label,
      regionLabel: item.regionLabel || formatRegionLabel(item.region),
      regionSpec: item.region,
      maskData: resolved.mask,
      maskPreviewUrl: createMaskPreviewDataUrl(resolved.mask, doc.width, doc.height),
      maskAreaPercent: validation.areaPercent,
      segmentationMethod: resolved.method,
      executionType: resolved.usedAiModel ? 'ai-assisted' : 'parametric',
      adjustments: item.parameters,
      lighting: item.lighting,
      effects: item.effects,
      enabled: true,
      intensityScale: 1,
      modelUsed: resolved.modelUsed,
    });
  }
  if (subOps.length === 0) return null;

  const primary = subOps[0];
  const usedAi = subOps.some((s) => s.executionType === 'ai-assisted');
  const modelUsed = subOps.find((s) => s.modelUsed)?.modelUsed;
  const preset = items[0].presetName;
  return {
    id: crypto.randomUUID(),
    kind: 'relight',
    operationName:
      subOps.length > 1
        ? `AI Plan (${subOps.length} edits)`
        : preset
          ? `Preset: ${preset}`
          : `AI ${items[0].operationType.replace('_', ' ')}`,
    prompt: command,
    enabled: true,
    targetLayerId: context.layer.id,
    region: { x: 0, y: 0, width: doc.width, height: doc.height },
    maskData: primary.maskData,
    maskPreviewUrl: primary.maskPreviewUrl,
    maskAreaPercent: primary.maskAreaPercent,
    segmentationMethod: primary.segmentationMethod,
    inpaintingModel: modelUsed || 'Parametric Engine',
    processingMode: 'balanced',
    parameters: { dilation: 0, feather: 0, includeShadow: false },
    seed: 0,
    processingTimeMs: 0,
    resolutionProcessed: `${doc.width}×${doc.height}px`,
    isGenerative: false,
    aiFootprintEstimate: usedAi ? 'AI-found mask + parametric (0 generative pixels)' : 'Parametric CPU (0 generative pixels)',
    status: 'completed',
    variants: [],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    conversational: {
      rawCommand: command,
      interpretedSummary: summary,
      operationType: subOps.length > 1 ? 'grouped_plan' : primary.operationType,
      regionLabel: subOps.length > 1 ? [...new Set(subOps.map((s) => s.regionLabel))].join(', ') : primary.regionLabel,
      regionSpec: primary.regionSpec,
      executionType: usedAi ? 'ai-assisted' : 'parametric',
      adjustments: primary.adjustments,
      lighting: primary.lighting,
      effects: primary.effects,
      presetName: preset,
      intensityScale: 1,
      pixelGeneration: 'None',
      modelUsed,
      parserSource: readBy ? 'slm' : 'rule-based-fallback',
      slmModelId: readBy,
      isPreview: false,
      subOperations: subOps,
    },
  };
}

/** Share of `mask` still covered by something found at the same place. */
function stillCovered(mask: Uint8Array, found: Uint8Array): number {
  let shared = 0;
  let total = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] <= 127) continue;
    total++;
    if (found[i] > 127) shared++;
  }
  return total ? shared / total : 0;
}

/** Grow a removal mask in proportion to the object, so no rim of it is left behind. */
export function removalDilation(areaPixels: number): number {
  return Math.max(4, Math.min(30, Math.round(Math.sqrt(areaPixels) * 0.04)));
}

async function removeOne(
  target: Removal,
  doc: DocumentTab,
  context: ConversationContext
): Promise<{ op: AiEditOperation; stillThere: boolean }> {
  const { layer } = context;
  const run = async (extra: number) => {
    const selection = combineSelections(null, target.mask, doc.width, doc.height, 'replace');
    if (!selection) throw new Error('There is nothing selected to remove.');
    const area = validateMaskForInpaint(target.mask, doc.width, doc.height).areaPixels;
    return runSmartRemovePipeline({
      layerCanvas: getWorkingLayerCanvas(doc, layer),
      layerId: layer.id,
      selection,
      mode: context.inpaintMode,
      dilation: removalDilation(area) + extra,
      feather: 4,
      includeShadow: true,
      variantCount: 1,
      prompt: target.query,
      segmentationMethod: 'Found by name or selected',
      signal: context.signal,
    });
  };
  const remains = async (op: AiEditOperation) => {
    if (!target.query) return false;
    try {
      const after = getWorkingLayerCanvas({ ...doc, aiOperations: [...(doc.aiOperations ?? []), op] }, layer);
      const { instances } = await locateObjects(after, target.query, context.signal);
      return instances.some((i) => stillCovered(target.mask, i.mask) > 0.5);
    } catch (err) {
      if (context.signal?.aborted) throw err;
      return false;
    }
  };

  let op = await run(0);
  context.onStage?.('Checking the result');
  if (!(await remains(op))) return { op, stillThere: false };
  context.onStage?.('Trying again with a wider area');
  op = await run(10);
  return { op, stillThere: await remains(op) };
}

/** Runs a removal or generated edit after the person has confirmed the area. */
export async function confirmPending(pending: PendingAction, context: ConversationContext): Promise<Turn> {
  const { doc, layer } = context;
  const selected = doc.selection?.active ? doc.selection.mask : null;
  if (!selected) return { kind: 'message', text: 'Paint or tap the area first, then press Confirm.' };
  const edited =
    selected.length !== pending.selectionMask.length || selected.some((v, i) => v !== pending.selectionMask[i]);

  if (pending.type === 'generate') {
    context.onStage?.('Creating new pixels on the GPU');
    let unchanged = false;
    const op = await runGenerativeEdit({
      layerCanvas: getWorkingLayerCanvas(doc, layer),
      layerId: layer.id,
      mask: selected,
      kind: pending.kind,
      prompt: pending.prompt,
      label: pending.label,
      signal: context.signal,
      onBarelyChanged: () => {
        unchanged = true;
      },
    });
    const text = unchanged
      ? `The area barely changed, so "${pending.label.toLowerCase()}" may not have worked. Undo, then try a larger area or other words.`
      : `Done: ${pending.label.toLowerCase()}. These pixels are AI-generated.`;
    return { kind: 'edit', ops: [op], text, notes: [] };
  }

  // A hand-corrected area replaces what was detected.
  const targets: Removal[] = edited ? [{ label: 'selected area', mask: new Uint8Array(selected) }] : pending.targets;
  const ops: AiEditOperation[] = [];
  const notes: string[] = [];
  let working = doc;
  for (const target of targets) {
    context.onStage?.(`Removing ${placeName(target.label)}`);
    const { op, stillThere } = await removeOne(target, working, context);
    ops.push(op);
    working = { ...working, aiOperations: [...(working.aiOperations ?? []), op] };
    if (stillThere) {
      notes.push(`Part of ${placeName(target.label)} may still be visible. Brush over it and remove it again.`);
    }
  }
  if (pending.then.length > 0) {
    const tone = await buildToneEdit(
      pending.command,
      pending.then,
      pending.then.map((o) => o.label).join(' • '),
      { ...working, selection: null },
      context
    );
    if (tone) ops.push(tone);
  }
  const removed = `Removed ${targets.map((t) => placeName(t.label)).join(' and ')}`;
  const also = pending.then.length
    ? `. ${describeEdits(pending.then).replace(/^Done: /, 'Also ').replace(/\.$/, '')}`
    : '';
  return { kind: 'edit', ops, text: `${removed}${also}.`, notes };
}
