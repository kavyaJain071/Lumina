import { describe, expect, it } from 'vitest';
import { getLayerStateSignature } from './compositor';
import { createSnapshot } from './history';
import { parseConversationalCommand } from './intentParser';
import { planConversationalOperations } from './operationPlanner';
import { buildAiDisclosureReport } from './projectSerializer';
import { AiEditOperation, DEFAULT_ADJUSTMENTS, DocumentTab } from './types';

function makeDummyOp(overrides: Partial<AiEditOperation> = {}): AiEditOperation {
  return {
    id: 'plan-1',
    kind: 'relight',
    operationName: 'AI Plan (3 edits)',
    enabled: true,
    targetLayerId: 'layer-1',
    region: { x: 0, y: 0, width: 100, height: 100 },
    maskData: new Uint8Array(100),
    maskPreviewUrl: '',
    maskAreaPercent: 100,
    segmentationMethod: 'Global',
    inpaintingModel: 'Parametric Engine',
    processingMode: 'balanced',
    parameters: { dilation: 0, feather: 0, includeShadow: false },
    seed: 0,
    processingTimeMs: 1,
    resolutionProcessed: '100x100',
    isGenerative: false,
    aiFootprintEstimate: '0',
    status: 'completed',
    variants: [],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    conversational: {
      rawCommand: 'Warm the image, increase contrast and brighten the subject',
      interpretedSummary: '3 edits',
      operationType: 'grouped_plan',
      regionLabel: 'Entire Image, Subject',
      regionSpec: { type: 'global', target: 'entire_image' },
      executionType: 'parametric',
      adjustments: { temperature: 20 },
      intensityScale: 1.0,
      pixelGeneration: 'None',
    },
    ...overrides,
  };
}

describe('Phase 5: Compound Operation Planning & Flexible NL', () => {
  it('plans multi-region compound commands into coordinated operations', () => {
    const plan = planConversationalOperations(
      'Brighten the person, warm the sky, darken the background a little and make the overall image slightly more cinematic.'
    );
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBe(4);
    expect(plan.operations[0].region).toEqual({ type: 'semantic', target: 'person' });
    expect(plan.operations[0].parameters.exposure).toBeGreaterThan(0);
    expect(plan.operations[1].region).toEqual({ type: 'semantic', target: 'sky' });
    expect(plan.operations[1].parameters.temperature).toBeGreaterThan(0);
    expect(plan.operations[2].region).toEqual({ type: 'semantic', target: 'background' });
    expect(plan.operations[2].parameters.exposure).toBeLessThan(0);
    expect(plan.operations[3].presetName).toBe('Cinematic');
  });

  it('plans "Warm the image, increase contrast and brighten the subject"', () => {
    const plan = planConversationalOperations('Warm the image, increase contrast and brighten the subject.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBe(3);
    expect(plan.operations[0].parameters.temperature).toBeGreaterThan(0);
    expect(plan.operations[1].parameters.contrast).toBeGreaterThan(0);
    expect(plan.operations[2].region).toEqual({ type: 'semantic', target: 'subject' });
    expect(plan.operations[2].parameters.exposure).toBeGreaterThan(0);
  });

  it('interprets flexible phrasing & synonyms ("Make it pop", "too dark, lift the lighting", "sky is washed out")', () => {
    const pop = parseConversationalCommand('Make it pop.');
    expect(pop.parameters.contrast).toBeGreaterThan(0);
    expect(pop.parameters.vibrance).toBeGreaterThan(0);

    const lift = parseConversationalCommand('This looks a bit dark, lift the lighting.');
    expect(lift.parameters.exposure).toBeGreaterThan(0);

    const washed = parseConversationalCommand('The sky is washed out.');
    expect(washed.region).toEqual({ type: 'semantic', target: 'sky' });
    expect(washed.parameters.highlights).toBeLessThan(0);
  });

  it('plans "Make the subject stand out" as coordinated subject + background operations', () => {
    const plan = planConversationalOperations('Make the subject stand out.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBe(2);
    expect(plan.operations[0].region).toEqual({ type: 'semantic', target: 'subject' });
    expect(plan.operations[1].region).toEqual({ type: 'semantic', target: 'background' });
  });
});

describe('Phase 5: Targeted Plan Refinements', () => {
  const prevOp = makeDummyOp();

  it('applies standalone Less to the latest card intensity', () => {
    const olderOp = makeDummyOp({ id: 'older' });
    const plan = planConversationalOperations('Less.', { previousConversationalOps: [olderOp, prevOp] });
    expect(plan.action).toBe('refine_plan');
    expect(plan.operations).toEqual([]);
    expect(plan.refinement).toMatchObject({ targetOpId: prevOp.id, kind: 'scale_all', multiplier: 0.72 });
  });

  it('applies additive warmth to the latest card even when it has no temperature setting', () => {
    const plan = planConversationalOperations('A bit warmer', {
      previousConversationalOps: [makeDummyOp({ conversational: { ...prevOp.conversational!, adjustments: {} } })],
    });
    expect(plan.action).toBe('refine_plan');
    expect(plan.operations).toEqual([]);
    expect(plan.refinement).toMatchObject({ targetOpId: prevOp.id, paramKey: 'temperature', delta: 7 });
    expect(planConversationalOperations('A bit warmer').action).toBe('plan');
    expect(planConversationalOperations('Less').action).toBe('clarify');
  });

  it('plans a new scoped Morning Light edit when a previous edit exists', () => {
    const plan = planConversationalOperations('Make this look like morning light while keeping the sky unchanged.', {
      previousConversationalOps: [prevOp],
    });
    expect(plan.action).toBe('plan');
    expect(plan.operations[0].presetName).toBe('Morning Light');
    expect(plan.operations[0].regionLabel).toBe('Entire Image (excluding Sky)');
  });

  it('targets specific parameter removal ("Undo the warmth but keep the contrast")', () => {
    const res = planConversationalOperations('Undo the warmth but keep the contrast.', {
      previousConversationalOps: [prevOp],
    });
    expect(res.action).toBe('refine_plan');
    expect(res.refinement?.kind).toBe('remove_param');
    expect(res.refinement?.paramKey).toBe('temperature');
  });

  it('targets specific parameter scaling ("Make the warmth less intense")', () => {
    const res = planConversationalOperations('Make the warmth less intense.', {
      previousConversationalOps: [prevOp],
    });
    expect(res.action).toBe('refine_plan');
    expect(res.refinement?.kind).toBe('scale_param');
    expect(res.refinement?.paramKey).toBe('temperature');
    expect(res.refinement?.multiplier).toBeLessThan(1);
  });

  it('targets sub-region parameter update ("Make the subject slightly brighter")', () => {
    const res = planConversationalOperations('Make the subject slightly brighter.', {
      previousConversationalOps: [prevOp],
    });
    expect(res.action).toBe('refine_plan');
    expect(res.refinement?.kind).toBe('update_sub_region_param');
    expect(res.refinement?.targetRegionLabel).toBe('subject');
    expect(res.refinement?.paramKey).toBe('exposure');
  });

  it('targets background exclusion ("Don\'t change the background") and whole-plan scaling', () => {
    const excl = planConversationalOperations("Don't change the background.", {
      previousConversationalOps: [prevOp],
    });
    expect(excl.action).toBe('refine_plan');
    expect(excl.refinement?.kind).toBe('exclude_region');

    const scale = planConversationalOperations('Reduce the intensity of the entire effect.', {
      previousConversationalOps: [prevOp],
    });
    expect(scale.action).toBe('refine_plan');
    expect(scale.refinement?.kind).toBe('scale_all');
    expect(scale.refinement?.multiplier).toBeLessThan(1);
  });
});

describe('Phase 5: State Signature, History Integrity & Export Disclosure', () => {
  const baseDoc: DocumentTab = {
    id: 'doc-1',
    name: 'Test.png',
    width: 100,
    height: 100,
    layers: [
      {
        id: 'layer-1',
        name: 'BG',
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
      },
    ],
    activeLayerId: 'layer-1',
    selection: null,
    aiOperations: [
      makeDummyOp({ id: 'committed-1' }),
      makeDummyOp({
        id: 'preview-1',
        conversational: {
          ...makeDummyOp().conversational!,
          isPreview: true,
        },
      }),
    ],
    history: [],
    historyIndex: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: true,
    snapToGrid: false,
    beforeAfter: false,
    beforeAfterSplit: 50,
    dirty: false,
  };

  it('excludes unaccepted preview operations from history snapshots and disclosure reports', () => {
    const snap = createSnapshot(baseDoc);
    expect(snap.aiOperations?.length).toBe(1);
    expect(snap.aiOperations?.[0].id).toBe('committed-1');

    const report = buildAiDisclosureReport(baseDoc);
    expect(report.operations.length).toBe(1);
    expect(report.operations[0].classification).toBe('parametric');
    expect(report.operations[0].pixelGeneration).toBe('None');
  });

  it('updates layer state signature when committed AI operations change', () => {
    const sig1 = getLayerStateSignature(baseDoc, 'layer-1');
    const doc2: DocumentTab = {
      ...baseDoc,
      aiOperations: [
        ...(baseDoc.aiOperations ?? []),
        makeDummyOp({ id: 'smart-remove-1', isGenerative: true, conversational: undefined }),
      ],
    };
    const sig2 = getLayerStateSignature(doc2, 'layer-1');
    expect(sig1).not.toBe(sig2);
  });
});
