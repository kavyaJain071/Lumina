import { describe, expect, it } from 'vitest';
import { parseConversationalCommand } from './intentParser';
import { planConversationalOperations, replaceRelightMask } from './operationPlanner';
import { applyConversationalEditToImageData, applyDirectionalLightToImageData } from './parametricEffects';
import { combineRegionMasks, createSpatialMask } from './regionResolver';
import { AiEditOperation, DirectionalLightParams } from './types';

function makeImageData(w: number, h: number, r = 100, g = 100, b = 100): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData;
}

describe('Scoped Relight', () => {
  it('keeps the primary mask in sync and leaves other grouped masks untouched', () => {
    const first = { id: 'first', maskData: new Uint8Array([255, 0]) };
    const second = { id: 'second', maskData: new Uint8Array([0, 255]) };
    const operation = {
      id: 'relight', kind: 'relight', maskData: first.maskData,
      conversational: { subOperations: [first, second] },
    } as AiEditOperation;
    const patch = {
      maskData: new Uint8Array([0, 128]), maskPreviewUrl: 'refined',
      maskAreaPercent: 50, segmentationMethod: 'Refined Region Mask',
    };

    const primary = replaceRelightMask(operation, undefined, patch);
    expect(primary.id).toBe(operation.id);
    expect(primary.maskData).toBe(patch.maskData);
    expect(primary.conversational?.subOperations?.[0]).toMatchObject(patch);
    expect(primary.conversational?.subOperations?.[1]).toBe(second);

    const secondary = replaceRelightMask(operation, second.id, patch);
    expect(secondary.maskData).toBe(first.maskData);
    expect(secondary.conversational?.subOperations?.[0]).toBe(first);
    expect(secondary.conversational?.subOperations?.[1]).toMatchObject(patch);
    expect(replaceRelightMask(operation, 'missing', patch)).toBe(operation);

    const legacy = { ...operation, conversational: { ...operation.conversational!, subOperations: undefined } };
    expect(replaceRelightMask(legacy, undefined, patch)).toMatchObject(patch);
  });

  it('shows the sky exclusion in the Morning Light plan and operation label', () => {
    const plan = planConversationalOperations('Make this look like morning light, but keep the sky as is.');
    expect(plan.summary).toBe('Apply Morning Light preset to Entire Image (excluding Sky)');
    expect(plan.operations[0].label).toBe(plan.summary);
    expect(plan.operations[0].region).toEqual({
      type: 'combined',
      op: 'exclude',
      left: { type: 'global', target: 'entire_image' },
      right: { type: 'semantic', target: 'sky' },
    });
  });

  it('asks the language model only when the rules understood nothing', () => {
    const allowed = (command: string) => planConversationalOperations(command).allowSlmFallback ?? false;
    expect(allowed('Brighten only the left half of the sky')).toBe(false);
    expect(allowed('Make this product photo look like morning light')).toBe(false);
    expect(allowed('Make me look 10 years younger')).toBe(false);
    expect(allowed('Remove the lamp')).toBe(false);
    expect(allowed('Give the sky some oomph')).toBe(true);
  });

  it.each([
    'Turn this into a painting by Greg Rutkowski',
    'Turn it into an anime by Makoto Shinkai',
    'Turn it into a painting in the manner of Jeff Koons',
    'Make it look like Beeple made it',
    'Paint it in the style of Banksy',
  ])('shows the artist policy notice for "%s"', (command) => {
    const plan = planConversationalOperations(command);
    expect(plan.operations).toEqual([]);
    expect(plan.clarificationQuestion).toMatch(/named artist/);
    expect(plan.allowSlmFallback ?? false).toBe(false);
  });

  it('still restyles by medium without an artist', () => {
    expect(planConversationalOperations('Turn it into a sketch by hand').operations[0].generative?.prompt)
      .toBe('sketch artwork of the same scene');
    expect(planConversationalOperations('Make it an oil painting').operations[0].generative?.prompt)
      .toBe('oil painting artwork of the same scene');
  });

  it.each(['left', 'right'] as const)('defaults to +0.6 EV for the %s half of the sky', (side) => {
    const plan = planConversationalOperations(`Brighten only the ${side} half of the sky.`);
    expect(plan.operations[0].region).toEqual({
      type: 'combined',
      op: 'intersect',
      left: { type: 'semantic', target: 'sky' },
      right: { type: 'spatial', target: `${side}_half` },
    });
    expect(plan.operations[0].parameters.exposure).toBe(0.6);
  });

  it('preserves other brightening defaults and explicit magnitudes', () => {
    expect(parseConversationalCommand('Brighten the sky').parameters.exposure).toBe(0.45);
    expect(parseConversationalCommand('Brighten the left half of the sky slightly').parameters.exposure).toBe(0.25);
  });

  it.each([
    ['left third', 'left_third'],
    ['center third', 'center_third'],
    ['right third', 'right_third'],
    ['top third', 'top_third'],
    ['middle third', 'middle_third'],
    ['bottom third', 'bottom_third'],
  ])('resolves the %s before the broader spatial keyword', (phrase, target) => {
    const plan = planConversationalOperations(`Brighten the ${phrase} of the image`);
    expect(plan.operations[0].region).toEqual({ type: 'spatial', target });
  });

  it('separates light direction from the effect scope', () => {
    const global = planConversationalOperations('Light from the top left').operations[0];
    expect(global.region).toEqual({ type: 'global', target: 'entire_image' });
    expect(global.lighting?.direction).toBe('top_left');

    const local = planConversationalOperations('Add soft light from the right on the left half').operations[0];
    expect(local.region).toEqual({ type: 'spatial', target: 'left_half' });
    expect(local.lighting?.direction).toBe('right');
  });

  it('renders each of the six PRD presets distinctly', () => {
    const presets = ['Morning Light', 'Golden Hour', 'Overcast', 'Blue Hour', 'Studio Lighting', 'Neon Night'];
    const rendered = presets.map((preset) => {
      const plan = planConversationalOperations(`Apply ${preset}`);
      const op = plan.operations[0];
      expect(op.presetName).toBe(preset);
      const image = makeImageData(4, 4, 110, 95, 80);
      const original = image.data.slice();
      applyConversationalEditToImageData(image, op.parameters, op.lighting, op.effects);
      expect(image.data).not.toEqual(original);
      return image.data.join(',');
    });
    expect(new Set(rendered).size).toBe(presets.length);
  });
});

describe('Phase 4: Intent Parser', () => {
  it('parses localized exposure & magnitude ("Brighten the sky a little")', () => {
    const res = parseConversationalCommand('Brighten the sky a little.');
    expect(res.action).toBe('adjust');
    expect(res.region).toEqual({ type: 'semantic', target: 'sky' });
    expect(res.parameters.exposure).toBeGreaterThan(0);
    expect(res.parameters.exposure!).toBeLessThan(0.4);
    expect(res.requiresClarification).toBe(false);
  });

  it('parses spatial temperature ("Warm up the left side of the image")', () => {
    const res = parseConversationalCommand('Warm up the left side of the image.');
    expect(res.action).toBe('adjust');
    expect(res.region).toEqual({ type: 'spatial', target: 'left_half' });
    expect(res.parameters.temperature).toBeGreaterThan(0);
  });

  it('parses region exclusions ("Make the subject brighter but keep the background unchanged")', () => {
    const res = parseConversationalCommand('Make the subject brighter but keep the background unchanged.');
    expect(res.action).toBe('adjust');
    expect(res.region.type).toBe('combined');
    if (res.region.type === 'combined') {
      expect(res.region.op).toBe('exclude');
      expect(res.region.left).toEqual({ type: 'semantic', target: 'subject' });
      expect(res.region.right).toEqual({ type: 'semantic', target: 'background' });
    }
    expect(res.parameters.exposure).toBeGreaterThan(0);
  });

  it('parses lighting presets ("Make this look like golden hour" & "more cinematic")', () => {
    const gh = parseConversationalCommand('Make this look like golden hour.');
    expect(gh.action).toBe('preset');
    expect(gh.presetName).toBe('Golden Hour');
    expect(gh.parameters.temperature).toBeGreaterThan(0);

    const cin = parseConversationalCommand('Make the image more cinematic.');
    expect(cin.action).toBe('preset');
    expect(cin.presetName).toBe('Cinematic');
    expect(cin.effects?.vignette).toBeLessThan(0);
  });

  it.each([
    ['Give it a blue-hour look', 'Give it a blue hour look'],
    ['Apply BLUE–HOUR to the left half', 'Apply Blue Hour to the left half'],
    ['Make it look like mornng light', 'Make it look like morning light'],
    ['Apply mornng light, but keep the sky unchanged', 'Apply morning light, but keep the sky unchanged'],
  ])('plans the same preset and scope for "%s"', (variant, canonical) => {
    const expected = planConversationalOperations(canonical);
    const actual = planConversationalOperations(variant);
    expect(expected.action).toBe('plan');
    expect(actual.operations).toEqual(expected.operations);
    expect(actual.rawCommand).toBe(variant);
  });

  it.each(['Good mornng', 'Give it a blue-hourglass look'])('does not infer a preset for "%s"', (command) => {
    expect(parseConversationalCommand(command).action).toBe('clarify');
  });

  it('parses directional lighting ("Add soft light coming from the upper left")', () => {
    const res = parseConversationalCommand('Add soft light coming from the upper left.');
    expect(res.action).toBe('lighting');
    expect(res.lighting?.direction).toBe('top_left');
    expect(res.lighting?.softness).toBeGreaterThanOrEqual(0.8);
    expect(res.lighting?.intensity).toBeGreaterThan(0);
  });

  it('parses blur, highlights on face, cooler shadows, and undo', () => {
    const blur = parseConversationalCommand('Make the background more blurred.');
    expect(blur.effects?.blur).toBeGreaterThan(0);
    expect(blur.region).toEqual({ type: 'semantic', target: 'background' });

    const hl = parseConversationalCommand('Reduce the highlights on the face.');
    expect(hl.parameters.highlights).toBeLessThan(0);
    expect(hl.region).toEqual({ type: 'semantic', target: 'face' });

    const cool = parseConversationalCommand('Make the shadows cooler.');
    expect(cool.parameters.temperature).toBeLessThan(0);

    const undo = parseConversationalCommand('Undo the last lighting adjustment.');
    expect(undo.action).toBe('undo');
  });

  it('parses relative refinement referencing previous Edit Card', () => {
    const prevOp: AiEditOperation = {
      id: 'op-1',
      kind: 'relight',
      operationName: 'Preset: Golden Hour',
      enabled: true,
      targetLayerId: 'l1',
      region: { x: 0, y: 0, width: 100, height: 100 },
      maskData: new Uint8Array(100 * 100),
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
        rawCommand: 'Make this look like golden hour',
        interpretedSummary: 'Apply Golden Hour',
        operationType: 'preset',
        regionLabel: 'Entire Image',
        regionSpec: { type: 'global', target: 'entire_image' },
        executionType: 'parametric',
        adjustments: { temperature: 28 },
        intensityScale: 1.0,
        pixelGeneration: 'None',
      },
    };

    const res = parseConversationalCommand('Make the previous edit slightly less intense.', {
      previousConversationalOps: [prevOp],
    });
    expect(res.action).toBe('refine');
    expect(res.referenceOpId).toBe('op-1');
    expect(res.refineDelta?.intensityMultiplier).toBeLessThan(1);
  });

  it('asks for clarification on unsupported or ambiguous commands without hallucinating', () => {
    const unsupported = parseConversationalCommand('Turn the dog into a spaceship');
    expect(unsupported.requiresClarification).toBe(true);

    const ambiguous = parseConversationalCommand('Do something to the sky');
    expect(ambiguous.requiresClarification).toBe(true);
  });
});

describe('Phase 4: Region Resolver & Parametric Effects', () => {
  it('generates spatial masks and supports intersect / exclude algebra', () => {
    const left = createSpatialMask(20, 20, 'left_half');
    const top = createSpatialMask(20, 20, 'top_half');
    expect(left[0]).toBeGreaterThan(200);
    expect(left[19]).toBeLessThan(50);

    const inter = combineRegionMasks('intersect', left, top);
    expect(inter[0]).toBeGreaterThan(200); // top-left
    expect(inter[19 * 20 + 0]).toBeLessThan(50); // bottom-left

    const excl = combineRegionMasks('exclude', left, top);
    expect(excl[0]).toBeLessThan(50); // top-left excluded
    expect(excl[19 * 20 + 0]).toBeGreaterThan(200); // bottom-left kept
  });

  it('applies localized adjustments strictly inside mask and preserves unmasked pixels', () => {
    const img = makeImageData(10, 10, 100, 100, 100);
    const mask = new Uint8Array(100);
    mask[0] = 255; // only pixel (0,0) masked

    applyConversationalEditToImageData(img, { exposure: 1.0 }, undefined, undefined, mask, 1.0);
    expect(img.data[0]).toBeGreaterThan(150); // masked pixel brightened
    expect(img.data[4]).toBe(100); // unmasked pixel (1,0) untouched
  });

  it('applies 2D directional light stronger near light origin than far corner', () => {
    const img = makeImageData(20, 20, 100, 100, 100);
    applyDirectionalLightToImageData(img, {
      direction: 'top_left',
      intensity: 0.6,
      softness: 0.8,
      warmth: 20,
      falloff: 1.0,
    });
    const topLeftR = img.data[0];
    const bottomRightR = img.data[(19 * 20 + 19) * 4];
    expect(topLeftR).toBeGreaterThan(bottomRightR);
  });

  it('reuses directional falloff across mask and intensity changes and refreshes it for new geometry', () => {
    const light: DirectionalLightParams = {
      direction: 'top_left', intensity: 0.6, softness: 0.8, warmth: 20, falloff: 1,
    };
    const render = (lighting: DirectionalLightParams, mask?: Uint8Array, scale = 1) => {
      const img = makeImageData(3, 2);
      applyDirectionalLightToImageData(img, lighting, mask, scale);
      return img.data;
    };
    const full = render(light, undefined, 1.3);
    const moved = { ...light, direction: 'bottom_right' as const, softness: 0.4, falloff: 1.5 };
    const movedOutput = render(moved);
    const mask = new Uint8Array([0, 255, 64, 255, 0, 128]);
    render(light, mask, 0.7);
    expect(render(light, undefined, 1.3)).toEqual(full);
    expect(render(moved)).toEqual(movedOutput);
  });
});
