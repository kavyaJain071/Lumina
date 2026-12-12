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

  it('keeps black black and does not clip bright detail', () => {
    const black = makeImageData(0, 0, 0);
    applyBasicAdjustmentsToImageData(black, { ...DEFAULT_ADJUSTMENTS, temperature: 80, exposure: 0.5 });
    expect(Array.from(black.data.slice(0, 3))).toEqual([0, 0, 0]);

    const bright = [makeImageData(220, 220, 220), makeImageData(240, 240, 240)];
    for (const img of bright) applyBasicAdjustmentsToImageData(img, { ...DEFAULT_ADJUSTMENTS, exposure: 1 });
    expect(bright[0].data[0]).toBeGreaterThan(220);
    expect(bright[1].data[0]).toBeGreaterThan(bright[0].data[0]);
    expect(bright[1].data[0]).toBeLessThan(255);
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

  it('preserves the color pipeline output with soft masking and non-opaque pixels', () => {
    const img = {
      width: 6,
      height: 1,
      data: new Uint8ClampedArray([
        33, 95, 177, 255, 7, 200, 120, 128, 180, 42, 75, 0,
        115, 115, 115, 255, 245, 210, 195, 255, 0, 255, 140, 255,
      ]),
      colorSpace: 'srgb',
    } as ImageData;
    applyBasicAdjustmentsToImageData(img, {
      ...DEFAULT_ADJUSTMENTS,
      exposure: 0.6, brightness: 5, contrast: -13, temperature: 23, tint: -8,
      highlights: 17, shadows: -9, levelsBlack: 12, levelsMid: 1.12, levelsWhite: 232, gamma: 0.93,
      hue: 24, saturation: 15, vibrance: 21,
    }, new Uint8Array([255, 128, 255, 255, 64, 0]));
    expect(Array.from(img.data)).toEqual([
      65, 83, 240, 255, 16, 210, 184, 128, 180, 42, 75, 0,
      202, 192, 167, 255, 243, 217, 205, 255, 0, 255, 140, 255,
    ]);
  });
});
