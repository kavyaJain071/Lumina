import {
  extractRegionSpec,
  formatRegionLabel,
  ParsedConversationalIntent,
  parseConversationalCommand,
} from './intentParser';
import {
  AiEditOperation,
  BasicAdjustments,
  DirectionalLightParams,
  LocalEffectParams,
  RegionSpec,
} from './types';
import { GenerativeRequest, IDENTITY_REFUSAL, matchGenerativeRequest } from './generativeRules';
import { normalizeWording } from './wording';

export function replaceRelightMask(
  operation: AiEditOperation,
  subId: string | undefined,
  mask: Pick<AiEditOperation, 'maskData' | 'maskPreviewUrl' | 'maskAreaPercent' | 'segmentationMethod'>
): AiEditOperation {
  const metadata = operation.conversational;
  if (operation.kind !== 'relight' || !metadata) return operation;
  const subOperations = metadata.subOperations;
  if (!subOperations?.length) return subId ? operation : { ...operation, ...mask };
  const index = subId ? subOperations.findIndex((sub) => sub.id === subId) : 0;
  if (index < 0) return operation;
  return {
    ...operation,
    ...(index === 0 ? mask : {}),
    conversational: {
      ...metadata,
      subOperations: subOperations.map((sub, i) => i === index ? { ...sub, ...mask } : sub),
    },
  };
}

export interface PlannedOperationItem {
  operationType: string;
  label: string;
  region: RegionSpec;
  regionLabel: string;
  parameters: Partial<BasicAdjustments>;
  lighting?: DirectionalLightParams;
  effects?: LocalEffectParams;
  presetName?: string;
  isRemoval?: boolean;
  generative?: GenerativeRequest;
}

export interface PlannedPlanRefinement {
  targetOpId: string;
  kind:
    | 'scale_all'
    | 'scale_param'
    | 'remove_param'
    | 'update_sub_region_param'
    | 'exclude_region';
  paramKey?: keyof BasicAdjustments | 'vignette' | 'blur' | 'sharpen' | 'lighting';
  multiplier?: number;
  delta?: number;
  targetSubOperationId?: string;
  targetRegionLabel?: string;
  excludeRegion?: RegionSpec;
  summary: string;
}

export interface ConversationalOperationPlan {
  action: 'plan' | 'undo' | 'redo' | 'refine_plan' | 'clarify';
  rawCommand: string;
  summary: string;
  operations: PlannedOperationItem[];
  refinement?: PlannedPlanRefinement;
  clarificationQuestion?: string;
  /** Parts of the request the rules could not read. They are reported, never silently dropped. */
  unparsed?: string[];
  /** Set only when the rules understood nothing, so a language model may try instead. */
  allowSlmFallback?: boolean;
}

function clampParameters(params: Partial<BasicAdjustments>): Partial<BasicAdjustments> {
  const out: Partial<BasicAdjustments> = { ...params };
  if (out.exposure !== undefined) out.exposure = Math.max(-2, Math.min(2, out.exposure));
  if (out.brightness !== undefined) out.brightness = Math.max(-100, Math.min(100, out.brightness));
  if (out.contrast !== undefined) out.contrast = Math.max(-100, Math.min(100, out.contrast));
  if (out.highlights !== undefined) out.highlights = Math.max(-100, Math.min(100, out.highlights));
  if (out.shadows !== undefined) out.shadows = Math.max(-100, Math.min(100, out.shadows));
  if (out.temperature !== undefined) out.temperature = Math.max(-100, Math.min(100, out.temperature));
  if (out.tint !== undefined) out.tint = Math.max(-100, Math.min(100, out.tint));
  if (out.saturation !== undefined) out.saturation = Math.max(-100, Math.min(100, out.saturation));
  if (out.vibrance !== undefined) out.vibrance = Math.max(-100, Math.min(100, out.vibrance));
  return out;
}

function detectTargetedParam(
  text: string
): keyof BasicAdjustments | 'vignette' | 'blur' | 'sharpen' | 'lighting' | null {
  if (/\b(warmth|warm|temperature|cool|coolness)\b/.test(text)) return 'temperature';
  if (/\b(brightness|brighter|exposure|bright)\b/.test(text)) return 'exposure';
  if (/\b(contrast)\b/.test(text)) return 'contrast';
  if (/\b(highlight|highlights)\b/.test(text)) return 'highlights';
  if (/\b(shadow|shadows)\b/.test(text)) return 'shadows';
  if (/\b(saturation|saturated|vibrance)\b/.test(text)) return 'saturation';
  if (/\b(vignette)\b/.test(text)) return 'vignette';
  if (/\b(blur)\b/.test(text)) return 'blur';
  if (/\b(sharpen)\b/.test(text)) return 'sharpen';
  if (/\b(lighting|light)\b/.test(text)) return 'lighting';
  return null;
}

/**
 * Splits a compound natural-language command into independent clauses while
 * extracting any global negative constraints (e.g. "keep the background unchanged").
 */
function splitCompoundClauses(rawCommand: string): {
  clauses: string[];
  globalExclusion?: RegionSpec;
} {
  let working = rawCommand.trim();
  let globalExclusion: RegionSpec | undefined;

  const exclRegex =
    /(?:,?\s*(?:but|and|while)?\s*)((?:keep(?:ing)?|leave|leaving)\s+(?:the\s+)?(?:subject|background|sky|person|face|skin)\s+(?:unchanged|alone|as is|as it is|untouched|natural)|(?:don't|do not)\s+(?:touch|change|affect|modify)\s+(?:the\s+)?(?:subject|background|sky|person|face|skin)|without\s+(?:(?:changing|affecting|touching|modifying)\s+)?(?:the\s+)?(?:subject|background|sky|person|face|skin))/i;
  const exclMatch = working.match(exclRegex);
  if (exclMatch) {
    const { region } = extractRegionSpec(exclMatch[1], false);
    // extractRegionSpec returns an exclude or semantic region; grab the semantic target
    const targetMatch = exclMatch[1].toLowerCase().match(/(subject|background|sky|person|face|skin)/);
    if (targetMatch) {
      const target = targetMatch[1] === 'skin' ? 'face' : targetMatch[1];
      globalExclusion = { type: 'semantic', target: target as 'subject' | 'background' | 'sky' | 'person' | 'face' };
    } else if (region.type === 'combined' && region.op === 'exclude') {
      globalExclusion = region.right;
    }
    working = working.replace(exclMatch[0], ' ').trim();
  }

  const rawClauses = working
    .split(/(?:,|;|\band\b|\bthen\b|\bwhile\b|\bwith\b|\bbut\b|\.)+/i)
    .map((c) => c.trim())
    .filter((c) => c.length > 1);

  return { clauses: rawClauses.length > 0 ? rawClauses : [rawCommand], globalExclusion };
}

function applyExclusion(region: RegionSpec, exclusion?: RegionSpec): RegionSpec {
  if (!exclusion) return region;
  if (region.type === 'semantic' && exclusion.type === 'semantic' && region.target === exclusion.target) {
    return region;
  }
  if (region.type === 'combined' && region.op === 'exclude') return region;
  return {
    type: 'combined',
    op: 'exclude',
    left: region,
    right: exclusion,
  };
}

/**
 * Operation Planner: converts a natural-language instruction (single, compound,
 * diagnostic, or targeted refinement) into a validated multi-operation plan.
 */
export function planConversationalOperations(
  rawCommand: string,
  options: {
    hasActiveSelection?: boolean;
    previousConversationalOps?: AiEditOperation[];
    visualContext?: {
      lighting?: {
        exposure?: string;
        temperature?: string;
        highlight_clip_pct?: number;
        mean_luminance?: number;
      };
    } | null;
  } = {}
): ConversationalOperationPlan {
  const trimmed = normalizeWording(rawCommand).trim();
  const text = trimmed.toLowerCase();
  const prevOps = options.previousConversationalOps ?? [];
  const latestOp = prevOps.length > 0 ? prevOps[prevOps.length - 1] : undefined;

  if (!trimmed || trimmed.length < 2) {
    return {
      action: 'clarify',
      rawCommand,
      summary: 'Waiting for instruction',
      operations: [],
      clarificationQuestion:
        'Please enter a lighting or adjustment command (e.g. "Warm the image, increase contrast and brighten the subject").',
    };
  }

  const singleCheck = parseConversationalCommand(trimmed, options);
  const refuse = (question: string): ConversationalOperationPlan => ({
    action: 'clarify', rawCommand, summary: 'Outside what this editor does', operations: [],
    clarificationQuestion: question,
  });

  // New content is checked on the whole sentence: "a beach and palm trees" is one prompt.
  const generative = matchGenerativeRequest(trimmed);
  if (generative) {
    if ('refusal' in generative) return refuse(generative.refusal);
    const { request, region, regionLabel } = generative;
    const verb = { replace: 'Replace', add: 'Add', restyle: 'Restyle' }[request.kind];
    const label = `${verb} ${request.kind === 'add' ? request.prompt : regionLabel}`;
    return {
      action: 'plan', rawCommand, summary: label,
      operations: [{ operationType: 'generate', label, region, regionLabel, parameters: {}, generative: request }],
    };
  }
  if (/\b(?:look|appear)\s+(?:\d+\s+years?\s+)?(?:younger|older)\b/.test(text)) {
    return refuse(IDENTITY_REFUSAL);
  }

  // Explicit preset commands start a new plan, even when they include an exclusion.
  if (latestOp?.conversational && singleCheck.action !== 'preset') {
    if (singleCheck.action === 'refine' && /^(less|stronger)[.!?]*$/.test(text)) {
      return {
        action: 'refine_plan',
        rawCommand,
        summary: singleCheck.summary,
        operations: [],
        refinement: {
          targetOpId: latestOp.id,
          kind: 'scale_all',
          multiplier: singleCheck.refineDelta?.intensityMultiplier,
          summary: text.startsWith('less') ? 'Done: a bit less' : 'Done: a bit stronger',
        },
      };
    }

    const temperatureDelta = singleCheck.refineDelta?.parameterDeltas?.temperature;
    if (temperatureDelta && /^(?:(?:a (?:bit|little)|slightly)\s+)?(?:warmer|cooler)[.!?]*$/.test(text)) {
      const subs = latestOp.conversational.subOperations;
      const enabled = subs?.filter((sub) => sub.enabled);
      const target = enabled?.find((sub) => sub.adjustments.temperature !== undefined) ?? enabled?.[0] ?? subs?.[0];
      return {
        action: 'refine_plan',
        rawCommand,
        summary: singleCheck.summary,
        operations: [],
        refinement: {
          targetOpId: latestOp.id,
          kind: 'update_sub_region_param',
          paramKey: 'temperature',
          delta: temperatureDelta,
          targetSubOperationId: target?.id,
          summary: temperatureDelta > 0 ? 'Increased warmth' : 'Reduced warmth',
        },
      };
    }

    // "Undo the warmth but keep the contrast" / "Keep the warmth but remove the vignette" / "Undo the brightness adjustment"
    const undoSpecificMatch = text.match(/\b(?:undo|remove|disable|drop)\s+(?:the\s+)?([a-z]+)(?:\s+adjustment)?\b/);
    if (undoSpecificMatch && !/\b(?:last|previous)\s+(?:edit|lighting|change)\b/.test(text)) {
      const targetParam = detectTargetedParam(undoSpecificMatch[1]);
      if (targetParam) {
        return {
          action: 'refine_plan',
          rawCommand,
          summary: `Remove ${targetParam} from "${latestOp.operationName}"`,
          operations: [],
          refinement: {
            targetOpId: latestOp.id,
            kind: 'remove_param',
            paramKey: targetParam,
            summary: `Removed ${targetParam}`,
          },
        };
      }
    }

    // "Don't change the background" / "Actually, keep the background unchanged"
    const exclRefMatch = text.match(
      /(?:don't|do not)\s+(?:change|touch|affect)\s+(?:the\s+)?(background|subject|sky|face|person)|(?:actually,?\s+)?keep(?:ing)?\s+(?:the\s+)?(background|subject|sky|face|person)\s+(?:unchanged|as it is|alone)/
    );
    if (exclRefMatch) {
      const word = (exclRefMatch[1] || exclRefMatch[2]) as 'background' | 'subject' | 'sky' | 'face' | 'person';
      return {
        action: 'refine_plan',
        rawCommand,
        summary: `Exclude ${word} from "${latestOp.operationName}"`,
        operations: [],
        refinement: {
          targetOpId: latestOp.id,
          kind: 'exclude_region',
          excludeRegion: { type: 'semantic', target: word },
          summary: `Excluded ${word}`,
        },
      };
    }

    // "Reduce the intensity of the entire effect" / "Make the whole effect less intense" / "Make the last change less aggressive"
    if (
      /\b(entire effect|whole effect|previous edit|last change)\b/.test(text) &&
      /\b(less intense|reduce|less aggressive|tone down|weaker|more intense|stronger)\b/.test(text)
    ) {
      const weaker = /\b(less|reduce|tone down|weaker)\b/.test(text);
      return {
        action: 'refine_plan',
        rawCommand,
        summary: `${weaker ? 'Reduce' : 'Increase'} intensity of "${latestOp.operationName}"`,
        operations: [],
        refinement: {
          targetOpId: latestOp.id,
          kind: 'scale_all',
          multiplier: weaker ? 0.7 : 1.3,
          summary: weaker ? 'Done: toned down the last edit' : 'Done: strengthened the last edit',
        },
      };
    }

    // "Make the warmth less intense" / "Increase the contrast a little" / "Make the subject slightly brighter"
    if (
      /^(make|reduce|increase|less|more|slightly|a little)\b/.test(text) &&
      !/\b(golden hour|sunset|cinematic|blue hour|stand out)\b/.test(text)
    ) {
      const targetParam = detectTargetedParam(text);
      const regionMatch = text.match(/\b(subject|background|sky|face|person)\b/);
      if (regionMatch && targetParam) {
        const sign = /\b(darker|less|reduce|lower|cooler)\b/.test(text) ? -1 : 1;
        return {
          action: 'refine_plan',
          rawCommand,
          summary: `Adjust ${targetParam} on ${regionMatch[1]}`,
          operations: [],
          refinement: {
            targetOpId: latestOp.id,
            kind: 'update_sub_region_param',
            paramKey: targetParam,
            targetRegionLabel: regionMatch[1],
            delta: sign * (targetParam === 'exposure' ? 0.25 : 10),
            summary: `Updated ${regionMatch[1]} ${targetParam}`,
          },
        };
      }
      if (targetParam && !regionMatch) {
        const weaker = /\b(less|reduce|lower)\b/.test(text);
        return {
          action: 'refine_plan',
          rawCommand,
          summary: `${weaker ? 'Reduce' : 'Increase'} ${targetParam}`,
          operations: [],
          refinement: {
            targetOpId: latestOp.id,
            kind: 'scale_param',
            paramKey: targetParam,
            multiplier: weaker ? 0.65 : 1.35,
            summary: `${weaker ? 'Reduced' : 'Increased'} ${targetParam}`,
          },
        };
      }
    }
  }

  // 2. Global Undo / Redo (when not targeting a specific sub-parameter)
  if (singleCheck.action === 'undo' || singleCheck.action === 'redo') {
    return {
      action: singleCheck.action,
      rawCommand,
      summary: singleCheck.summary,
      operations: [],
    };
  }

  // 3. Multi-clause & diagnostic expansion
  const { clauses, globalExclusion } = splitCompoundClauses(trimmed);
  const operations: PlannedOperationItem[] = [];
  const unparsed: string[] = [];
  // "remove the cables and the sign": the second half borrows the verb of the first.
  let removing = false;

  for (const clause of clauses) {
    const cl = clause.toLowerCase();

    // Conversational Smart Remove clause ("Remove the person standing on the left")
    const startsRemoval = /\b(remove|erase|delete|get rid of|take out)\b/.test(cl);
    const continuesRemoval = removing && /^(?:the|that|this|those|these|a|an)\s+[a-z' -]+$/.test(cl);
    if (
      (startsRemoval || continuesRemoval) &&
      !/\b(vignette|warmth|contrast|brightness|exposure|blur|sharpen|effect)\b/.test(cl)
    ) {
      removing = true;
      const phrase = clause.replace(/\b(get rid of|take out)\b/i, 'remove');
      let { region } = extractRegionSpec(
        continuesRemoval && !startsRemoval ? `remove ${phrase}` : phrase,
        Boolean(options.hasActiveSelection)
      );
      if (region.type === 'global' && region.target === 'entire_image') {
        if (options.hasActiveSelection) region = { type: 'global', target: 'current_selection' };
        else return { action: 'clarify', rawCommand, summary: 'Select the removal target', operations: [],
          clarificationQuestion: 'Select the object to remove by tapping it, or name it, for example "remove the lamp".' };
      }
      const label = formatRegionLabel(region);
      operations.push({
        operationType: 'smart_remove',
        label: `Remove ${label}`,
        region,
        regionLabel: label,
        parameters: {},
        isRemoval: true,
      });
      continue;
    }
    removing = false;

    // Handle "make the subject stand out" / "subject doesn't stand out" as 2 coordinated ops
    if (/\bsubject\b/.test(cl) && /\bstand out\b/.test(cl)) {
      operations.push({
        operationType: 'exposure',
        label: 'Brighten & sharpen subject',
        region: applyExclusion({ type: 'semantic', target: 'subject' }, globalExclusion),
        regionLabel: formatRegionLabel(applyExclusion({ type: 'semantic', target: 'subject' }, globalExclusion)),
        parameters: { exposure: 0.3, contrast: 14 },
      });
      if (!globalExclusion || globalExclusion.type !== 'semantic' || globalExclusion.target !== 'background') {
        operations.push({
          operationType: 'exposure',
          label: 'Subtly darken background',
          region: { type: 'semantic', target: 'background' },
          regionLabel: 'Background',
          parameters: { exposure: -0.25 },
        });
      }
      continue;
    }

    // Handle "professional portrait" as coordinated portrait lighting
    if (/\bprofessional portrait\b/.test(cl)) {
      operations.push({
        operationType: 'lighting',
        label: 'Portrait warm key light',
        region: applyExclusion({ type: 'global', target: 'entire_image' }, globalExclusion),
        regionLabel: formatRegionLabel(applyExclusion({ type: 'global', target: 'entire_image' }, globalExclusion)),
        parameters: { temperature: 10, contrast: 8 },
        lighting: { direction: 'top_left', intensity: 0.25, softness: 0.85, warmth: 18, falloff: 1.0 },
      });
      continue;
    }

    const parsed: ParsedConversationalIntent = parseConversationalCommand(clause, {
      hasActiveSelection: options.hasActiveSelection,
      previousConversationalOps: prevOps,
      visualContext: options.visualContext,
    });

    const tone = cl.match(/\b(?:warm|cool)\s+(?:the\s+)?(shadows|highlights)\b/);
    if (tone && parsed.parameters.temperature !== undefined) {
      const tonal: RegionSpec = { type: 'tonal', target: tone[1] === 'shadows' ? 'shadows' : 'highlights' };
      const scoped: RegionSpec = parsed.region.type === 'global' && parsed.region.target === 'entire_image'
        ? tonal : { type: 'combined', op: 'intersect', left: parsed.region, right: tonal };
      const region = applyExclusion(scoped, globalExclusion);
      operations.push({ operationType: 'temperature', region, regionLabel: formatRegionLabel(region),
        label: `Temperature ${parsed.parameters.temperature} on ${formatRegionLabel(region)}`,
        parameters: { temperature: parsed.parameters.temperature } });
      continue;
    }

    if (parsed.requiresClarification || parsed.action === 'clarify') {
      unparsed.push(clause);
      continue;
    }

    const finalRegion = applyExclusion(parsed.region, globalExclusion);
    const finalRegionLabel = formatRegionLabel(finalRegion);
    const label = parsed.summary.endsWith(parsed.regionLabel)
      ? `${parsed.summary.slice(0, -parsed.regionLabel.length)}${finalRegionLabel}`
      : parsed.summary;

    operations.push({
      operationType: parsed.presetName ? `preset:${parsed.presetName}` : parsed.operation,
      label,
      region: finalRegion,
      regionLabel: finalRegionLabel,
      parameters: clampParameters(parsed.parameters),
      lighting: parsed.lighting,
      effects: parsed.effects,
      presetName: parsed.presetName,
    });
  }

  // Fallback to single command parser if clause splitting missed a valid single command
  if (operations.length === 0 && !singleCheck.requiresClarification) {
    const finalRegion = applyExclusion(singleCheck.region, globalExclusion);
    operations.push({
      operationType: singleCheck.presetName ? `preset:${singleCheck.presetName}` : singleCheck.operation,
      label: singleCheck.summary,
      region: finalRegion,
      regionLabel: formatRegionLabel(finalRegion),
      parameters: clampParameters(singleCheck.parameters),
      lighting: singleCheck.lighting,
      effects: singleCheck.effects,
      presetName: singleCheck.presetName,
    });
  }

  if (operations.length === 0) {
    return {
      action: 'clarify',
      rawCommand,
      summary: 'Clarification needed',
      operations: [],
      allowSlmFallback: true,
      clarificationQuestion:
        singleCheck.clarificationQuestion ??
        'I could not identify a supported parametric adjustment in that command. Try specifying brightness, contrast, warmth, blur, directional light, or a preset.',
    };
  }

  return {
    action: 'plan',
    rawCommand,
    ...(unparsed.length > 0 && { unparsed }),
    summary:
      operations.length === 1
        ? operations[0].label
        : `${operations.length} coordinated edits: ${operations.map((o) => o.label).join(' • ')}`,
    operations,
  };
}
