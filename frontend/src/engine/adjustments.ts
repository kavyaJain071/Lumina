import { BasicAdjustments, DEFAULT_ADJUSTMENTS } from './types';

export function hasActiveAdjustments(adj: BasicAdjustments): boolean {
  return (
    adj.brightness !== DEFAULT_ADJUSTMENTS.brightness ||
    adj.contrast !== DEFAULT_ADJUSTMENTS.contrast ||
    adj.exposure !== DEFAULT_ADJUSTMENTS.exposure ||
    adj.highlights !== DEFAULT_ADJUSTMENTS.highlights ||
    adj.shadows !== DEFAULT_ADJUSTMENTS.shadows ||
    adj.saturation !== DEFAULT_ADJUSTMENTS.saturation ||
    adj.vibrance !== DEFAULT_ADJUSTMENTS.vibrance ||
    adj.temperature !== DEFAULT_ADJUSTMENTS.temperature ||
    adj.tint !== DEFAULT_ADJUSTMENTS.tint ||
    adj.hue !== DEFAULT_ADJUSTMENTS.hue ||
    Math.abs(adj.gamma - DEFAULT_ADJUSTMENTS.gamma) > 0.001 ||
    adj.levelsBlack !== DEFAULT_ADJUSTMENTS.levelsBlack ||
    Math.abs(adj.levelsMid - DEFAULT_ADJUSTMENTS.levelsMid) > 0.001 ||
    adj.levelsWhite !== DEFAULT_ADJUSTMENTS.levelsWhite
  );
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

type ColorComponents = [number, number, number];

/** Linear light where the curve starts compressing highlights. */
const SHOULDER = 0.5;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/**
 * A lookup table that multiplies light by `gain`, as a camera's exposure or white
 * balance does. Black stays black, and bright values ease into white instead of clipping.
 */
function lightTable(gain: number): Float64Array {
  const table = new Float64Array(256);
  const slope = (gain - SHOULDER) / (1 - SHOULDER);
  for (let v = 0; v < 256; v++) {
    let light = toLinear(v / 255) * gain;
    if (gain > 1 && light > SHOULDER) {
      const t = (light - SHOULDER) / (gain - SHOULDER);
      light = SHOULDER + (1 - SHOULDER) * ((slope * t) / (1 + (slope - 1) * t));
    }
    table[v] = toSrgb(Math.min(1, light)) * 255;
  }
  return table;
}

function rgbToHsl(r: number, g: number, b: number, color: ColorComponents): void {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  color[0] = h;
  color[1] = s;
  color[2] = l;
}

function hue2rgb(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h: number, s: number, l: number, color: ColorComponents): void {
  if (s === 0) {
    const v = Math.round(l * 255);
    color[0] = v;
    color[1] = v;
    color[2] = v;
    return;
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  color[0] = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
  color[1] = Math.round(hue2rgb(p, q, h) * 255);
  color[2] = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);
}

/**
 * Applies non-destructive BasicAdjustments to ImageData in-place (or masked by an optional Uint8Array).
 */
export function applyBasicAdjustmentsToImageData(
  imageData: ImageData,
  adj: BasicAdjustments,
  maskAlpha?: Uint8Array | null
): void {
  if (!hasActiveAdjustments(adj)) return;

  const data = imageData.data;
  const len = data.length;

  const brightnessOffset = (adj.brightness / 100) * 128;
  const contrastFactor =
    adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const invGamma = 1 / Math.max(0.1, adj.gamma);

  const blackPt = adj.levelsBlack;
  const whitePt = Math.max(blackPt + 1, adj.levelsWhite);
  const levelsSpan = whitePt - blackPt;
  const invLevelsMid = 1 / Math.max(0.1, adj.levelsMid);

  // One stop of the slider moves midtones about as far as it did before these
  // were computed in linear light.
  const exposureGain = Math.pow(2, adj.exposure * 2.2);
  const warmth = (adj.temperature / 100) * 0.9;
  const tint = (adj.tint / 100) * 0.9;
  const hueShift = adj.hue / 360;
  const satFactor = adj.saturation / 100;
  const vibFactor = adj.vibrance / 100;
  const hlFactor = adj.highlights / 100;
  const shFactor = adj.shadows / 100;
  const hasLight = adj.exposure !== 0 || adj.temperature !== 0 || adj.tint !== 0;
  const redTable = hasLight ? lightTable(exposureGain * Math.pow(2, warmth)) : null;
  const greenTable = hasLight ? lightTable(exposureGain * Math.pow(2, tint)) : null;
  const blueTable = hasLight ? lightTable(exposureGain * Math.pow(2, -warmth)) : null;
  const hasLevels = blackPt > 0 || whitePt < 255 || Math.abs(adj.levelsMid - 1) > 0.001;
  const hasBrightness = adj.brightness !== 0;
  const hasContrast = adj.contrast !== 0;
  const hasGamma = Math.abs(adj.gamma - 1) > 0.001;
  const color: ColorComponents | null = hueShift !== 0 || satFactor !== 0 || vibFactor !== 0 ? [0, 0, 0] : null;

  for (let i = 0, px = 0; i < len; i += 4, px++) {
    const a = data[i + 3];
    if (a === 0) continue;

    const maskWeight = maskAlpha ? maskAlpha[px] / 255 : 1;
    if (maskWeight <= 0) continue;

    const origR = data[i];
    const origG = data[i + 1];
    const origB = data[i + 2];

    let r = origR;
    let g = origG;
    let b = origB;

    // 1-2. Exposure, temperature and tint, in linear light
    if (redTable) {
      r = redTable[origR];
      g = greenTable![origG];
      b = blueTable![origB];
    }

    // 3. Levels (black/mid/white)
    if (hasLevels) {
      r = Math.pow(clamp255(((r - blackPt) / levelsSpan) * 255) / 255, invLevelsMid) * 255;
      g = Math.pow(clamp255(((g - blackPt) / levelsSpan) * 255) / 255, invLevelsMid) * 255;
      b = Math.pow(clamp255(((b - blackPt) / levelsSpan) * 255) / 255, invLevelsMid) * 255;
    }

    // 4. Highlights & Shadows (luminance-weighted)
    if (hlFactor !== 0 || shFactor !== 0) {
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (hlFactor !== 0 && lum > 0.5) {
        const w = (lum - 0.5) * 2;
        const delta = hlFactor * 60 * w;
        r += delta;
        g += delta;
        b += delta;
      }
      if (shFactor !== 0 && lum < 0.5) {
        const w = (0.5 - lum) * 2;
        const delta = shFactor * 60 * w;
        r += delta;
        g += delta;
        b += delta;
      }
    }

    // 5. Brightness & Contrast
    if (hasBrightness) {
      r += brightnessOffset;
      g += brightnessOffset;
      b += brightnessOffset;
    }
    if (hasContrast) {
      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;
    }

    // 6. Gamma
    if (hasGamma) {
      r = Math.pow(clamp255(r) / 255, invGamma) * 255;
      g = Math.pow(clamp255(g) / 255, invGamma) * 255;
      b = Math.pow(clamp255(b) / 255, invGamma) * 255;
    }

    r = clamp255(r);
    g = clamp255(g);
    b = clamp255(b);

    // 7. Hue, Saturation, Vibrance
    if (color) {
      rgbToHsl(r, g, b, color);
      let h = color[0];
      let s = color[1];
      const l = color[2];
      if (hueShift !== 0) {
        h = (h + hueShift + 1) % 1;
      }
      if (satFactor !== 0) {
        s = Math.max(0, Math.min(1, s * (1 + satFactor)));
      }
      if (vibFactor !== 0) {
        const boost = vibFactor * (1 - s);
        s = Math.max(0, Math.min(1, s + boost * 0.5));
      }
      hslToRgb(h, s, l, color);
      r = color[0];
      g = color[1];
      b = color[2];
    }

    if (maskWeight < 1) {
      data[i] = Math.round(origR + (r - origR) * maskWeight);
      data[i + 1] = Math.round(origG + (g - origG) * maskWeight);
      data[i + 2] = Math.round(origB + (b - origB) * maskWeight);
    } else {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
}
