import { describe, expect, it } from 'vitest';
import {
  cleanupMask,
  clearSegmentationCache,
  expandMaskWithShadows,
  localInpaintRegion,
  morphMask,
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
