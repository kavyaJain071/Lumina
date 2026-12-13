import { describe, expect, it } from 'vitest';
import { planConversationalOperations } from './operationPlanner';
import { applyConversationalEditToImageData } from './parametricEffects';
import { AiEditOperation } from './types';

function makeLandscapeImageData(w = 64, h = 48): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (y < h * 0.4) {
        // Pale sky
        data[p] = 175;
        data[p + 1] = 195;
        data[p + 2] = 220;
      } else {
        // Rocky foreground
        data[p] = 95;
        data[p + 1] = 88;
        data[p + 2] = 80;
      }
      data[p + 3] = 255;
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
}

describe('Phase 10: Natural-Language Visual Intent & 8-Prompt Verification', () => {
  it('Test 1: "Increase the sunlight." produces calibrated sunlight plan and brightens/warms pixels', () => {
    const plan = planConversationalOperations('Increase the sunlight.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBeGreaterThanOrEqual(1);
    const op = plan.operations[0];
    expect(op.parameters.exposure).toBeGreaterThan(0);
    expect(op.parameters.temperature).toBeGreaterThan(0);
    expect(op.lighting).toBeDefined();

    // Verify actual pixel execution
    const img = makeLandscapeImageData();
    const beforeR = img.data[(30 * 64 + 32) * 4];
    applyConversationalEditToImageData(img, op.parameters, op.lighting, op.effects, null, 1);
    const afterR = img.data[(30 * 64 + 32) * 4];
    expect(afterR).toBeGreaterThan(beforeR);
  });

  it('Test 2: "Brighten the sky a little." targets sky without clarify fallback', () => {
    const plan = planConversationalOperations('Brighten the sky a little.');
    expect(plan.action).toBe('plan');
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].region).toEqual({ type: 'semantic', target: 'sky' });
    expect(plan.operations[0].parameters.exposure).toBeGreaterThan(0);
  });

  it('Test 3: "Make this look like golden hour." produces warm golden-hour preset', () => {
    const plan = planConversationalOperations('Make this look like golden hour.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBeGreaterThanOrEqual(1);
    expect(plan.operations[0].presetName).toBe('Golden Hour');
    expect(plan.operations[0].parameters.temperature).toBeGreaterThan(0);
  });

  it('Test 4: "Make the sunlight stronger on the rocks." targets the rocks by name', () => {
    const plan = planConversationalOperations('Make the sunlight stronger on the rocks.');
    expect(plan.action).toBe('plan');
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].region).toEqual({ type: 'object', query: 'rocks', plural: true });
    expect(plan.operations[0].parameters.exposure).toBeGreaterThan(0);
  });

  it('Test 5: "Make the people brighter without changing the background." excludes background', () => {
    const plan = planConversationalOperations('Make the people brighter without changing the background.');
    expect(plan.action).toBe('plan');
    expect(plan.operations).toHaveLength(1);
    expect(plan.operations[0].region).toEqual({
      type: 'combined',
      op: 'exclude',
      left: { type: 'semantic', target: 'person', plural: true },
      right: { type: 'semantic', target: 'background' },
    });
    expect(plan.operations[0].parameters.exposure).toBeGreaterThan(0);
  });

  it('Test 6: "Make the photograph brighter but preserve the natural colors." brightens without altering saturation', () => {
    const plan = planConversationalOperations('Make the photograph brighter but preserve the natural colors.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBeGreaterThanOrEqual(1);
    const brightOp = plan.operations[0];
    expect(brightOp.parameters.exposure).toBeGreaterThan(0);
    expect(brightOp.parameters.saturation ?? 0).toBe(0);
  });

  it('Test 7: "Make it look more cinematic with warm sunlight." coordinates cinematic + sunlight', () => {
    const plan = planConversationalOperations('Make it look more cinematic with warm sunlight.');
    expect(plan.action).toBe('plan');
    expect(plan.operations.length).toBe(2);
    expect(plan.operations[0].presetName).toBe('Cinematic');
    expect(plan.operations[1].parameters.temperature).toBeGreaterThan(0);
    expect(plan.operations[1].parameters.exposure).toBeGreaterThan(0);
  });

  it('Test 8: "Make the warmth less intense." refines previous conversational edit', () => {
    const prevOp = {
      id: 'op-prev',
      kind: 'relight',
      operationName: 'Sunlight',
      enabled: true,
      targetLayerId: 'layer-1',
      region: { type: 'global', target: 'entire_image' },
      maskData: new Uint8Array(0),
      maskPreviewUrl: '',
      maskAreaPercent: 100,
      segmentationMethod: 'Global',
      inpaintingModel: 'Parametric',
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
        rawCommand: 'Increase the sunlight',
        interpretedSummary: 'Enhance natural sunlight',
        operationType: 'enhance_sunlight',
        regionLabel: 'Entire Image',
        regionSpec: { type: 'global', target: 'entire_image' },
        executionType: 'parametric',
        adjustments: { exposure: 0.28, temperature: 12 },
        intensityScale: 1,
        pixelGeneration: 'None',
      },
    } as unknown as AiEditOperation;

    const refine = planConversationalOperations('Make the warmth less intense.', {
      previousConversationalOps: [prevOp],
    });
    expect(refine.action).toBe('refine_plan');
    expect(refine.refinement?.kind).toBe('scale_param');
    expect(refine.refinement?.paramKey).toBe('temperature');
    expect(refine.refinement?.multiplier).toBeLessThan(1);
  });
});
