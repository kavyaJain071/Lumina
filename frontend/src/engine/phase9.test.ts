import { describe, expect, it, vi } from 'vitest';
import { tryParseWithSlm } from './slmClient';
import {
  answerVisualQuestion,
  clearVisualContextCache,
  getCachedVisualContext,
  getOrAnalyzeVisualContext,
  isVisualQuestion,
  VisualContext,
} from './visualContext';

const sampleVisualContext: VisualContext = {
  image_id: 'doc-1',
  image_hash: 'abc123',
  cacheHit: false,
  processingTimeMs: 42,
  scene_summary: 'Landscape outdoor image (1200x800), balanced lighting, moderate contrast, warm color cast, visible sky',
  scene_type: 'outdoor',
  orientation: 'landscape',
  subjects: [
    {
      id: 'person_1',
      type: 'person',
      description: 'Detected face / person',
      position: { x: 0.2, y: 0.3, width: 0.15, height: 0.4 },
      position_label: 'left',
      confidence: 0.88,
    },
  ],
  regions: [
    { id: 'sky_1', type: 'sky', description: 'Upper sky region (~38% of upper frame)', confidence: 0.82 },
    { id: 'background_1', type: 'background', description: 'Surrounding background', confidence: 0.85 },
  ],
  relationships: ['Primary subject is located at left of the frame.', 'Main subject is darker than the background by 22.0%.'],
  lighting: {
    mean_luminance: 118.4,
    exposure: 'balanced',
    contrast: 'moderate contrast',
    temperature: 'warm',
    subject_vs_background_diff_pct: -22,
    highlight_clip_pct: 1.2,
    shadow_crush_pct: 3.4,
  },
  color_profile: {
    dominant_colors: [{ hex: '#3070b0', name: 'sky blue/cool', sharePercent: 35.0 }],
    warmth_delta: 18.2,
  },
  composition: { width: 1200, height: 800, sharpness_variance: 210.5 },
  uncertainties: ['Specific object/scene nouns beyond sky, faces, lighting, and saliency are inferred conservatively.'],
};

describe('Phase 9: Conversational Execution, Empty-Plan Guard & Visual Intelligence', () => {
  it('rejects SLM responses that return empty parameters ({}) so empty adjustments never reach UI', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        usedSlm: true,
        modelId: 'Qwen/Qwen2.5-0.5B-Instruct',
        plan: {
          summary: 'empty params',
          operations: [
            { operationType: 'brightness', region: 'sky', parameters: {}, label: 'Brightness' },
            { operationType: 'contrast', region: 'subject', parameters: { contrast: 0 }, label: 'Contrast' },
          ],
        },
      }),
    }) as unknown as typeof fetch;

    const res = await tryParseWithSlm('Warm the sky and brighten the subject', undefined, sampleVisualContext);
    expect(res).toBeNull();
    globalThis.fetch = origFetch;
  });

  it('passes visualContext to /api/ai/parse-intent and accepts valid non-zero operations', async () => {
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        usedSlm: true,
        modelId: 'Qwen/Qwen2.5-0.5B-Instruct',
        plan: {
          summary: 'Warm sky',
          operations: [{ operationType: 'temperature', region: 'sky', parameters: { temperature: 22 }, label: 'Warm sky' }],
        },
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await tryParseWithSlm('Warm the sky', undefined, sampleVisualContext);
    expect(res).not.toBeNull();
    expect(res!.plan.operations).toHaveLength(1);
    expect(res!.plan.operations[0].parameters.temperature).toBe(22);

    const reqBody = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(reqBody.visualContext.scene_type).toBe('outdoor');
    globalThis.fetch = origFetch;
  });

  it('keeps a semantic region narrowed to part of the image', async () => {
    const origFetch = globalThis.fetch;
    const operation = { operationType: 'contrast', parameters: { contrast: 10 }, label: 'Contrast' };
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        usedSlm: true,
        plan: {
          operations: [
            { ...operation, region: 'sky', spatial: 'left_half' },
            { ...operation, region: 'entire_image', spatial: 'bottom_third' },
            { ...operation, region: 'sky', spatial: 'nowhere' },
          ],
        },
      }),
    }) as unknown as typeof fetch;

    const res = await tryParseWithSlm('Give the left half of the sky more punch');
    globalThis.fetch = origFetch;
    const sky = { type: 'semantic', target: 'sky' };
    expect(res!.plan.operations.map((op) => op.region)).toEqual([
      { type: 'combined', op: 'intersect', left: sky, right: { type: 'spatial', target: 'left_half' } },
      { type: 'spatial', target: 'bottom_third' },
      sky,
    ]);
  });

  it('distinguishes visual questions from editing instructions and answers without editing', () => {
    expect(isVisualQuestion('What is the main subject in this photograph?')).toBe(true);
    expect(isVisualQuestion('Describe the lighting.')).toBe(true);
    expect(isVisualQuestion('Is the main subject too dark compared to the background?')).toBe(true);
    expect(isVisualQuestion('Make the person brighter')).toBe(false);
    expect(isVisualQuestion('Warm the sky and increase contrast')).toBe(false);

    const ans = answerVisualQuestion('Is the main subject too dark compared to the background?', sampleVisualContext);
    expect(ans).toContain('22% darker than the background');
    expect(ans).toContain('Note:');
  });

  it('routes polite edit requests and visual questions to their respective handlers', () => {
    expect(isVisualQuestion('Can you improve the left half?')).toBe(false);
    expect(isVisualQuestion('Do something to the sky')).toBe(false);
    expect(isVisualQuestion('Could you darken the sky a little?')).toBe(false);
    expect(isVisualQuestion('Would you please increase the contrast?')).toBe(false);
    expect(isVisualQuestion('Please brighten the sky a little?')).toBe(false);
    expect(isVisualQuestion('Darken the sky a little?')).toBe(false);
    expect(isVisualQuestion('Can you describe the lighting?')).toBe(true);
    expect(isVisualQuestion('Could you tell me where the subject is?')).toBe(true);
    expect(isVisualQuestion('Please tell me where the subject is?')).toBe(true);
  });

  it('caches VisualContext per (docId, stateSignature) and invalidates when signature changes', async () => {
    clearVisualContextCache();
    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => sampleVisualContext,
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const mockCanvas = {
      width: 200,
      height: 150,
      toDataURL: () => 'data:image/jpeg;base64,AAAA',
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    const first = await getOrAnalyzeVisualContext('doc-1', 'sig-v1', mockCanvas);
    expect(first.cacheHit).toBe(false);
    expect(getCachedVisualContext('doc-1', 'sig-v1')).not.toBeNull();

    const second = await getOrAnalyzeVisualContext('doc-1', 'sig-v1', mockCanvas);
    expect(second.cacheHit).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // State signature changes after Smart Remove -> re-analyzes
    await getOrAnalyzeVisualContext('doc-1', 'sig-v2', mockCanvas);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    globalThis.fetch = origFetch;
  });
});
