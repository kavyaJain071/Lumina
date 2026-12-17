import { describe, expect, it } from 'vitest';
import { getLayerStateSignature } from './compositor';
import { getEffectiveMaskAlpha } from './masking';
import { applyHistoryIndex, createSnapshot, pushHistory, replaceAiOperation } from './history';
import { planConversationalOperations } from './operationPlanner';
import { buildAiDisclosureReport, serializeDocument } from './projectSerializer';
import { resolveRegionToMask } from './regionResolver';
import { combineSelections, createRectMask, paintSelectionDab } from './selection';
import { AiEditOperation, DEFAULT_ADJUSTMENTS, DocumentTab, Layer } from './types';

function makeMockCanvas(width = 100, height = 100): HTMLCanvasElement {
  const ctx = {
    drawImage: () => undefined,
  };
  return {
    width,
    height,
    toDataURL: () =>
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

it('replaces a Smart Remove result without changing its identity, position, or enabled state', () => {
  const earlier = { ...makeSmartRemoveOp(), id: 'earlier' };
  const target = { ...makeSmartRemoveOp(), id: 'target', enabled: false, createdAt: 10 };
  const later = { ...makeSmartRemoveOp(), id: 'later' };
  const result = { ...makeSmartRemoveOp(), id: 'new-result', maskAreaPercent: 7, createdAt: 20 };
  withMockDocument(() => {
    const doc = pushHistory(makeTestDoc([earlier, target, later]), 'Before update');
    const updated = pushHistory(replaceAiOperation(doc, target.id, result), 'Update Smart Remove');
    expect(updated.aiOperations?.[0]).toBe(earlier);
    expect(updated.aiOperations?.[1]).toMatchObject({ id: target.id, enabled: false, createdAt: 10, maskAreaPercent: 7 });
    expect(updated.aiOperations?.[2]).toBe(later);
    expect(applyHistoryIndex(updated, 0).aiOperations?.[1].maskAreaPercent).toBe(target.maskAreaPercent);
    expect(applyHistoryIndex(updated, 1).aiOperations?.[1].maskAreaPercent).toBe(7);
    expect(replaceAiOperation(doc, 'missing', result)).toBe(doc);
  });
});

function withMockDocument<T>(fn: () => T): T {
  const origDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: () => makeMockCanvas(100, 100),
  };
  try {
    return fn();
  } finally {
    if (origDoc === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = origDoc;
    }
  }
}

function makeTestDoc(aiOperations: AiEditOperation[] = []): DocumentTab {
  const layer: Layer = {
    id: 'layer-1',
    name: 'Background',
    type: 'raster',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
    canvas: makeMockCanvas(100, 100),
  };

  return {
    id: 'doc-1',
    name: 'integration-test.png',
    width: 100,
    height: 100,
    layers: [layer],
    activeLayerId: 'layer-1',
    aiOperations,
    selection: null,
    history: [],
    historyIndex: -1,
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: false,
    snapToGrid: false,
    beforeAfter: false,
    beforeAfterSplit: 0.5,
    dirty: false,
  };
}

function makeSmartRemoveOp(overrides: Partial<AiEditOperation> = {}): AiEditOperation {
  return {
    id: 'sr-1',
    kind: 'smart-remove',
    operationName: 'Smart Remove',
    enabled: true,
    targetLayerId: 'layer-1',
    region: { x: 10, y: 10, width: 30, height: 30 },
    maskData: new Uint8Array(100 * 100),
    maskPreviewUrl: 'data:image/png;base64,AAAA',
    maskAreaPercent: 9,
    segmentationMethod: 'SAM (facebook/sam-vit-base)',
    confidence: 0.94,
    inpaintingModel: 'LaMa (big-lama)',
    processingMode: 'balanced',
    parameters: { dilation: 4, feather: 6, includeShadow: false },
    seed: 42,
    processingTimeMs: 320,
    resolutionProcessed: '100x100',
    isGenerative: true,
    aiFootprintEstimate: '9%',
    status: 'completed',
    variants: [
      { id: 'v1', seed: 42, label: 'Balanced #1', patchCanvas: makeMockCanvas(30, 30) },
      { id: 'v2', seed: 99, label: 'Balanced #2', patchCanvas: makeMockCanvas(30, 30) },
    ],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeConversationalOp(overrides: Partial<AiEditOperation> = {}): AiEditOperation {
  return {
    id: 'conv-1',
    kind: 'relight',
    operationName: 'Warm sky & brighten subject',
    enabled: true,
    targetLayerId: 'layer-1',
    region: { x: 0, y: 0, width: 100, height: 100 },
    maskData: new Uint8Array(100 * 100),
    maskPreviewUrl: 'data:image/png;base64,BBBB',
    maskAreaPercent: 100,
    segmentationMethod: 'Semantic (Sky, Subject)',
    inpaintingModel: 'Parametric Engine',
    processingMode: 'balanced',
    parameters: { dilation: 0, feather: 0, includeShadow: false },
    seed: 0,
    processingTimeMs: 12,
    resolutionProcessed: '100x100',
    isGenerative: false,
    aiFootprintEstimate: '0%',
    status: 'completed',
    variants: [{ id: 'cv1', seed: 0, label: 'Parametric', patchCanvas: makeMockCanvas(100, 100) }],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    conversational: {
      rawCommand: 'Warm the sky and brighten the subject',
      interpretedSummary: '2 coordinated parametric edits',
      operationType: 'grouped_plan',
      regionLabel: 'Sky, Subject',
      regionSpec: { type: 'global', target: 'entire_image' },
      executionType: 'parametric',
      adjustments: { temperature: 18, exposure: 0.3 },
      intensityScale: 1.0,
      pixelGeneration: 'None',
      isPreview: false,
    },
    ...overrides,
  };
}

describe('Phase 7 E2E Integration Workflows', () => {
  it('keeps tonal edits in their luminance range and missing selections empty', async () => {
    const pixels = Uint8ClampedArray.from([0, 0, 0, 255, 255, 255, 255, 255]);
    const canvas = { width: 2, height: 1, getContext: () => ({ getImageData: () => ({ data: pixels }) }) } as unknown as HTMLCanvasElement;
    for (const target of ['shadows', 'highlights'] as const) {
      const result = await resolveRegionToMask({ type: 'tonal', target }, canvas, 'audit', null);
      expect([...result.mask]).toEqual(target === 'shadows' ? [255, 0] : [0, 255]);
    }
    const missing = await resolveRegionToMask({ type: 'global', target: 'current_selection' }, canvas, 'audit', null);
    expect([...missing.mask]).toEqual([0, 0]);
    const removal = planConversationalOperations('Remove the cables and the sign');
    expect(removal.operations.map((op) => op.region)).toEqual([
      { type: 'object', query: 'cables', plural: true },
      { type: 'object', query: 'sign' },
    ]);
  });
  it('feathers a stored layer mask without changing its source pixels', () => {
    const rgba = Uint8ClampedArray.from([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255]);
    const canvas = { getContext: () => ({ getImageData: () => ({ data: rgba }) }) } as unknown as HTMLCanvasElement;
    const mask = { canvas, density: 100, enabled: true, feather: 1, inverted: false, showOverlay: false };
    expect([...getEffectiveMaskAlpha(mask, 3, 1)]).toEqual([85, 85, 85]);
    expect([...getEffectiveMaskAlpha({ ...mask, feather: 0 }, 3, 1)]).toEqual([0, 255, 0]);
  });
  it('stores grouped masks once using their PNG representation', () => {
    const op = makeConversationalOp();
    op.conversational!.subOperations = [{
      id: 'sub', operationType: 'brighten', label: 'Brighten', regionLabel: 'Sky',
      regionSpec: { type: 'global', target: 'entire_image' }, maskData: op.maskData,
      maskPreviewUrl: op.maskPreviewUrl, maskAreaPercent: 100, segmentationMethod: 'global',
      executionType: 'parametric', adjustments: {}, enabled: true, intensityScale: 1,
    }];
    const sub = serializeDocument(makeTestDoc([op])).aiOperations![0].conversational!.subOperations![0];
    expect(sub).not.toHaveProperty('maskData');
    expect(sub.maskDataUrl).toBe(op.maskPreviewUrl);
  });
  it('Workflow A: Unified history snapshot & undo/redo track adjustments and committed AI ops while excluding previews', () => {
    withMockDocument(() => {
      const committedOp = makeSmartRemoveOp();
      const previewOp = makeConversationalOp({
        id: 'conv-preview',
        conversational: {
          ...makeConversationalOp().conversational!,
          isPreview: true,
        },
      });

      let doc = pushHistory(makeTestDoc([]), 'Initial');
      doc = {
        ...doc,
        aiOperations: [committedOp, previewOp],
        layers: [{ ...doc.layers[0], adjustments: { ...doc.layers[0].adjustments, exposure: 0.45 } }],
      };
      doc = pushHistory(doc, 'Adjust exposure + Smart Remove');

      const snap = createSnapshot(doc);
      expect(snap.layers[0].adjustments.exposure).toBe(0.45);
      expect(snap.aiOperations ?? []).toHaveLength(1);
      expect((snap.aiOperations ?? [])[0].id).toBe('sr-1');

      const undone = applyHistoryIndex(doc, doc.historyIndex - 1);
      expect(undone.layers[0].adjustments.exposure).toBe(0);
      expect(undone.aiOperations ?? []).toHaveLength(0);

      const redone = applyHistoryIndex(undone, undone.historyIndex + 1);
      expect(redone.layers[0].adjustments.exposure).toBe(0.45);
      expect(redone.aiOperations ?? []).toHaveLength(1);
    });
  });

  it('BUG-011: chat Strength and tone slider edits undo and redo one release at a time and keep the Edit Card', () => {
    withMockDocument(() => {
      const setStrength = (d: DocumentTab, value: number): DocumentTab => ({
        ...d,
        aiOperations: d.aiOperations!.map((o) => ({ ...o, conversational: { ...o.conversational!, intensityScale: value } })),
      });
      const setWarmth = (d: DocumentTab, value: number): DocumentTab => ({
        ...d,
        aiOperations: d.aiOperations!.map((o) => ({
          ...o,
          conversational: { ...o.conversational!, adjustments: { ...o.conversational!.adjustments, temperature: value } },
        })),
      });

      let doc = pushHistory(makeTestDoc([]), 'Initial');
      doc = pushHistory({ ...doc, aiOperations: [makeConversationalOp()] }, 'Morning Light');
      // A drag sends many live changes, then one history step when the slider is let go.
      for (const value of [1.1, 1.3, 1.5]) doc = setStrength(doc, value);
      doc = pushHistory(doc, 'Strength');
      doc = pushHistory(setWarmth(doc, 30), 'Warmth');
      const strengthOf = (d: DocumentTab) => d.aiOperations?.[0]?.conversational?.intensityScale;
      const warmthOf = (d: DocumentTab) => d.aiOperations?.[0]?.conversational?.adjustments.temperature;

      const undoWarmth = applyHistoryIndex(doc, doc.historyIndex - 1);
      expect(undoWarmth.aiOperations).toHaveLength(1);
      expect([strengthOf(undoWarmth), warmthOf(undoWarmth)]).toEqual([1.5, 18]);
      const undoStrength = applyHistoryIndex(undoWarmth, undoWarmth.historyIndex - 1);
      expect(undoStrength.aiOperations).toHaveLength(1);
      expect(undoStrength.aiOperations![0].id).toBe('conv-1');
      expect(strengthOf(undoStrength)).toBe(1);
      const redoStrength = applyHistoryIndex(undoStrength, undoStrength.historyIndex + 1);
      expect(strengthOf(redoStrength)).toBe(1.5);
      const redoWarmth = applyHistoryIndex(redoStrength, redoStrength.historyIndex + 1);
      expect([strengthOf(redoWarmth), warmthOf(redoWarmth)]).toEqual([1.5, 30]);
    });
  });

  it('Workflow B: Selection mask refinement (add/subtract brush) + Smart Remove state signature', () => {
    const rectMask = createRectMask(40, 40, 10, 10, 12, 12);
    let sel = paintSelectionDab(
      { active: true, mask: rectMask, width: 40, height: 40, bounds: { x: 10, y: 10, width: 12, height: 12 }, feather: 0 },
      40,
      40,
      25,
      25,
      4,
      100,
      100,
      'add'
    );
    expect(sel).not.toBeNull();
    expect(sel!.mask[25 * 40 + 25]).toBe(255);

    sel = paintSelectionDab(sel, 40, 40, 15, 15, 3, 100, 100, 'subtract');
    expect(sel).not.toBeNull();
    expect(sel!.mask[15 * 40 + 15]).toBe(0);

    const docBefore = makeTestDoc([]);
    const sigBefore = getLayerStateSignature(docBefore, 'layer-1');
    const docAfter = makeTestDoc([makeSmartRemoveOp()]);
    const sigAfter = getLayerStateSignature(docAfter, 'layer-1');
    expect(sigAfter).not.toBe(sigBefore);
  });

  it('Workflow C: Compound conversational plan + targeted intensity refinement', () => {
    const plan = planConversationalOperations('Warm the sky and increase contrast');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBeGreaterThanOrEqual(2);

    const prevOp = makeConversationalOp();
    const refine = planConversationalOperations('Make the previous edit slightly less intense', {
      previousConversationalOps: [prevOp],
    });
    expect(refine.action).toBe('refine_plan');
    expect(refine.refinement?.kind).toBe('scale_all');
    expect(refine.refinement?.multiplier).toBeLessThan(1);
  });

  it('Workflow D: Conversational AI → Smart Remove ("Remove the person on the left and warm the sky")', () => {
    const plan = planConversationalOperations('Remove the person on the left and warm the sky', { hasActiveSelection: true });
    expect(plan.action).toBe('plan');

    const removalOps = plan.operations.filter((op) => op.isRemoval);
    const adjustOps = plan.operations.filter((op) => !op.isRemoval);

    expect(removalOps).toHaveLength(1);
    expect(removalOps[0].operationType).toBe('smart_remove');
    expect(removalOps[0].isRemoval).toBe(true);
    expect(removalOps[0].region).toEqual({
      type: 'combined',
      op: 'intersect',
      left: { type: 'semantic', target: 'person' },
      right: { type: 'spatial', target: 'left_half' },
    });

    expect(adjustOps.length).toBeGreaterThanOrEqual(1);
    expect(adjustOps[0].parameters.temperature).toBeGreaterThan(0);
  });

  it('hands the existing mask to Smart Remove when a command refers to the selected object', async () => {
    const selectedMask = createRectMask(40, 40, 10, 10, 12, 12);
    const selection = combineSelections(null, selectedMask, 40, 40, 'replace');
    const plan = planConversationalOperations('Erase that bin', { hasActiveSelection: true });
    expect(plan.operations[0]).toMatchObject({
      isRemoval: true,
      region: { type: 'global', target: 'current_selection' },
      regionLabel: 'Current Selection',
    });
    const resolved = await resolveRegionToMask(plan.operations[0].region, makeMockCanvas(40, 40), 'image', selection);
    expect(resolved.mask).toEqual(selectedMask);
  });

  it('Workflow E & F: Project serialization persists committed aiOperations and excludes previews', () => {
    const committedSr = makeSmartRemoveOp();
    const committedConv = makeConversationalOp();
    const cancelledPreview = makeConversationalOp({
      id: 'preview-cancelled',
      conversational: {
        ...makeConversationalOp().conversational!,
        isPreview: true,
      },
    });

    const doc = makeTestDoc([committedSr, committedConv, cancelledPreview]);
    const serialized = serializeDocument(doc);

    expect(serialized.aiOperations).toBeDefined();
    expect(serialized.aiOperations).toHaveLength(2);
    expect(serialized.aiOperations!.map((o) => o.id)).toEqual(['sr-1', 'conv-1']);
    expect(serialized.aiOperations![0].variants[0].patchDataUrl).toContain('data:image/png');

    const disclosure = buildAiDisclosureReport(doc);
    expect(disclosure.originalImagePreserved).toBe(true);
    expect(disclosure.operations).toHaveLength(2);
  });
});
