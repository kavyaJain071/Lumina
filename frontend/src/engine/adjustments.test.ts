import { describe, expect, it } from 'vitest';
import { applyBasicAdjustmentsToImageData, hasActiveAdjustments } from './adjustments';
import { DEFAULT_ADJUSTMENTS } from './types';

function makeImageData(r: number, g: number, b: number, a = 255): ImageData {
  return {
    width: 1,
    height: 1,
    data: new Uint8ClampedArray([r, g, b, a]),
    colorSpace: 'srgb',
  } as ImageData;
}

describe('BasicAdjustments Engine', () => {
  it('detects default adjustments as inactive', () => {
    expect(hasActiveAdjustments(DEFAULT_ADJUSTMENTS)).toBe(false);
    expect(hasActiveAdjustments({ ...DEFAULT_ADJUSTMENTS, brightness: 10 })).toBe(true);
  });

  it('increases pixel luminance when brightness and exposure increase', () => {
    const img = makeImageData(100, 100, 100);
    applyBasicAdjustmentsToImageData(img, { ...DEFAULT_ADJUSTMENTS, brightness: 50 });
    expect(img.data[0]).toBeGreaterThan(100);
    expect(img.data[1]).toBeGreaterThan(100);
    expect(img.data[2]).toBeGreaterThan(100);

    const expImg = makeImageData(80, 80, 80);
    applyBasicAdjustmentsToImageData(expImg, { ...DEFAULT_ADJUSTMENTS, exposure: 1 });
    expect(expImg.data[0]).toBeGreaterThan(150);
  });

  it('respects selection/mask alpha weighting', () => {
    const img = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([100, 100, 100, 255, 100, 100, 100, 255]),
      colorSpace: 'srgb',
    } as ImageData;
    const mask = new Uint8Array([255, 0]);
    applyBasicAdjustmentsToImageData(img, { ...DEFAULT_ADJUSTMENTS, brightness: 50 }, mask);
    expect(img.data[0]).toBeGreaterThan(100);
    expect(img.data[4]).toBe(100);
  });
});
