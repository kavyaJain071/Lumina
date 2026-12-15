import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupMask,
  clearSegmentationCache,
  expandMaskWithShadows,
  localInpaintRegion,
  morphMask,
  runGenerativeEdit,
  runSmartRemovePipeline,
  segmentObjectFromPoints,
  validateMaskForInpaint,
} from './smartRemove';

function makeObjectScene(w: number, h: number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const inBox = x >= 8 && x <= 14 && y >= 8 && y <= 14;
      data[p] = inBox ? 220 : 40;
      data[p + 1] = inBox ? 40 : 120;
      data[p + 2] = inBox ? 40 : 200;
      data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data, colorSpace: 'srgb' } as ImageData;
}

describe('Smart Remove Engine', () => {
  it('segments an object from a click point and computes confidence & bounds', () => {
    clearSegmentationCache();
    const img = makeObjectScene(24, 24);
    const res = segmentObjectFromPoints(img, [{ x: 11, y: 11 }], 'layer-1', 35);
    expect(res.confidence).toBeGreaterThan(0.5);
    expect(res.bounds.width).toBeGreaterThanOrEqual(5);
    expect(res.bounds.height).toBeGreaterThanOrEqual(5);
    expect(res.mask[11 * 24 + 11]).toBe(255);
    expect(res.mask[0]).toBe(0);
  });

  it('supports mask grow, shrink, cleanup, and shadow inclusion', () => {
    const mask = new Uint8Array(10 * 10);
    mask[5 * 10 + 5] = 255;
    const grown = morphMask(mask, 10, 10, 1);
    expect(grown[5 * 10 + 6]).toBe(255);

    const shrunk = morphMask(grown, 10, 10, -1);
    expect(shrunk[5 * 10 + 6]).toBe(0);
    expect(shrunk[5 * 10 + 5]).toBe(255);

    // Isolated 1px speckle should be cleaned up
    const noisy = new Uint8Array(10 * 10);
    noisy[2 * 10 + 2] = 255;
    const cleaned = cleanupMask(noisy, 10, 10);
    expect(cleaned[2 * 10 + 2]).toBe(0);

    // Shadow expansion into dark pixels below mask
    const darkScene = {
      width: 10,
      height: 10,
      data: new Uint8ClampedArray(10 * 10 * 4).fill(30),
      colorSpace: 'srgb',
    } as ImageData;
    const withShadow = expandMaskWithShadows(mask, darkScene, 10, 10);
    expect(withShadow[7 * 10 + 5]).toBeGreaterThan(0);
  });

  it('validates empty masks and warns on excessively large masks', () => {
    const empty = new Uint8Array(100);
    const emptyRes = validateMaskForInpaint(empty, 10, 10);
    expect(emptyRes.valid).toBe(false);
    expect(emptyRes.error).toBeTruthy();

    const huge = new Uint8Array(100).fill(255);
    const hugeRes = validateMaskForInpaint(huge, 10, 10);
    expect(hugeRes.valid).toBe(true);
    expect(hugeRes.areaPercent).toBe(100);
    expect(hugeRes.warning).toBeTruthy();

    const broad = new Uint8Array(100);
    broad.fill(255, 0, 37);
    expect(validateMaskForInpaint(broad, 10, 10).warning).toContain('37%');
  });

  it('inpaints strictly inside the mask and leaves outside pixels transparent on the patch', () => {
    const img = makeObjectScene(24, 24);
    const mask = new Uint8Array(24 * 24);
    for (let y = 8; y <= 14; y++) {
      for (let x = 8; x <= 14; x++) {
        mask[y * 24 + x] = 255;
      }
    }

    const v1 = localInpaintRegion(img.data, mask, 24, 24, 20, 101);
    const v2 = localInpaintRegion(img.data, mask, 24, 24, 20, 9999);

    // Outside the mask: patch alpha is 0 (source pixels remain untouched when composited)
    expect(v1[3]).toBe(0);
    // Inside the mask: patch alpha is 255 and reconstructed toward background blue/green
    const centerIdx = (11 * 24 + 11) * 4;
    expect(v1[centerIdx + 3]).toBe(255);
    expect(v1[centerIdx + 2]).toBeGreaterThan(v1[centerIdx]);
    expect(v2[centerIdx + 3]).toBe(255);
  });
});
describe('Smart Remove variants', () => {
  const global = globalThis as unknown as Record<'document' | 'Image' | 'fetch', unknown>;
  const original = { document: global.document, Image: global.Image, fetch: global.fetch };

  const makeCanvas = (width = 0, height = 0) =>
    ({
      width,
      height,
      toDataURL: () => 'data:image/png;base64,AAAA',
      getContext: () => ({
        drawImage: () => undefined,
        putImageData: () => undefined,
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: () => makeObjectScene(24, 24),
      }),
    }) as unknown as HTMLCanvasElement;

  beforeEach(() => {
    global.document = { createElement: () => makeCanvas() };
    global.Image = class {
      onload?: () => void;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    };
  });
  afterEach(() => {
    Object.assign(global, original);
  });

  const success = (extra: object = {}) => ({
    ok: true,
    json: async () => ({
      route: 'lama',
      modelUsed: 'LaMa',
      region: { x: 4, y: 4, width: 12, height: 12 },
      processingTimeMs: 100,
      patchPngBase64: 'AAAA',
      aiFootprintEstimate: 'estimate',
      ...extra,
    }),
  });
  const failure = { ok: false, status: 500, json: async () => ({ error: 'Inpainting failed' }) };

  async function run(variantCount: number, responses: object[], mode: 'balanced' | 'quality' = 'balanced') {
    const fetchMock = vi.fn();
    for (const response of responses) fetchMock.mockResolvedValueOnce(response);
    global.fetch = fetchMock;
    const mask = new Uint8Array(24 * 24);
    mask.fill(255, 240, 250);
    const op = await runSmartRemovePipeline({
      layerCanvas: makeCanvas(24, 24),
      layerId: 'layer-1',
      selection: { active: true, mask, width: 24, height: 24, bounds: { x: 0, y: 10, width: 10, height: 1 }, feather: 0 },
      mode,
      dilation: 0,
      feather: 0,
      includeShadow: false,
      variantCount,
      segmentationMethod: 'test',
    });
    const bodies = fetchMock.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string));
    return { op, bodies };
  }

  it('runs one fill per requested variant', async () => {
    const { op, bodies } = await run(3, [success(), success(), success()]);
    expect(bodies.map((body) => body.variantIndex)).toEqual([0, 1, 2]);
    expect(op.variants.map((v) => v.label)).toEqual(['LaMa 1', 'LaMa 2', 'LaMa 3']);
    expect(op.variants.map((v) => v.seed - op.seed)).toEqual([0, 1, 2]);
    expect(op.processingTimeMs).toBe(300);
    expect(op.aiFootprintEstimate).toBe('3 fills, each estimate');
  });

  it('sends a single request when one variant is requested', async () => {
    const { op, bodies } = await run(1, [success()]);
    expect(bodies).toHaveLength(1);
    expect(op.variants).toHaveLength(1);
  });

  it('keeps watercolor local despite existing remote consent and reports a CPU edit', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => 'yes' });
    const fetchMock = vi.fn().mockResolvedValue(success({
      route: 'watercolor', modelUsed: 'Watercolor filter (CPU)', isGenerative: false,
    }));
    global.fetch = fetchMock;
    try {
      const op = await runGenerativeEdit({
        layerCanvas: makeCanvas(24, 24), layerId: 'layer-1', mask: new Uint8Array(24 * 24).fill(255),
        kind: 'restyle', prompt: 'watercolour artwork', label: 'Watercolor',
      });
      const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
      expect(body).toMatchObject({ task: 'restyle', mode: 'fast', allowRemoteGpu: false });
      expect(op).toMatchObject({ kind: 'restyle', isGenerative: false, inpaintingModel: 'Watercolor filter (CPU)', opacity: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('does not retry an engine that fell back, and reports why', async () => {
    const { op, bodies } = await run(2, [success({ fallbackReason: 'SDXL requires CUDA' }), success()], 'quality');
    expect(bodies.map((body) => body.mode)).toEqual(['quality', 'balanced']);
    expect(op.inpaintingModel).toBe('LaMa · SDXL requires CUDA');
  });

  it('keeps finished variants when a later one fails', async () => {
    const { op } = await run(3, [success(), failure]);
    expect(op.variants).toHaveLength(1);
  });
});
