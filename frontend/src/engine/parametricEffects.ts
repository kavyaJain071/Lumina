import { applyBasicAdjustmentsToImageData, hasActiveAdjustments } from './adjustments';
import {
  BasicAdjustments,
  DEFAULT_ADJUSTMENTS,
  DirectionalLightParams,
  LightDirection,
  LocalEffectParams,
} from './types';

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

export function scaleAdjustments(
  patch: Partial<BasicAdjustments>,
  intensityScale: number
): BasicAdjustments {
  const adj: BasicAdjustments = { ...DEFAULT_ADJUSTMENTS };
  if (patch.brightness !== undefined) adj.brightness = patch.brightness * intensityScale;
  if (patch.contrast !== undefined) adj.contrast = patch.contrast * intensityScale;
  if (patch.exposure !== undefined) adj.exposure = patch.exposure * intensityScale;
  if (patch.highlights !== undefined) adj.highlights = patch.highlights * intensityScale;
  if (patch.shadows !== undefined) adj.shadows = patch.shadows * intensityScale;
  if (patch.saturation !== undefined) adj.saturation = patch.saturation * intensityScale;
  if (patch.vibrance !== undefined) adj.vibrance = patch.vibrance * intensityScale;
  if (patch.temperature !== undefined) adj.temperature = patch.temperature * intensityScale;
  if (patch.tint !== undefined) adj.tint = patch.tint * intensityScale;
  if (patch.hue !== undefined) adj.hue = patch.hue * intensityScale;
  if (patch.gamma !== undefined) adj.gamma = 1 + (patch.gamma - 1) * intensityScale;
  if (patch.levelsBlack !== undefined) adj.levelsBlack = patch.levelsBlack * intensityScale;
  if (patch.levelsMid !== undefined) adj.levelsMid = 1 + (patch.levelsMid - 1) * intensityScale;
  if (patch.levelsWhite !== undefined) adj.levelsWhite = 255 - (255 - patch.levelsWhite) * intensityScale;
  return adj;
}

function getLightOrigin(direction: LightDirection): [number, number] {
  switch (direction) {
    case 'top_left':
      return [0.08, 0.08];
    case 'top_right':
      return [0.92, 0.08];
    case 'bottom_left':
      return [0.08, 0.92];
    case 'bottom_right':
      return [0.92, 0.92];
    case 'top':
      return [0.5, 0.02];
    case 'bottom':
      return [0.5, 0.98];
    case 'left':
      return [0.02, 0.5];
    case 'right':
      return [0.98, 0.5];
    case 'center':
    default:
      return [0.5, 0.5];
  }
}

// Keep at most one preview's geometry in memory. The weights are independent of the image, mask and intensity.
const MAX_CACHED_LIGHT_PIXELS = 1024 * 1024;
let cachedLightFalloff: { key: string; weights: Float64Array } | undefined;

/**
 * 2D parametric directional lighting approximation with configurable direction,
 * softness, falloff, warmth, and intensity, masked by `maskAlpha`.
 */
export function applyDirectionalLightToImageData(
  imageData: ImageData,
  lighting: DirectionalLightParams,
  maskAlpha?: Uint8Array | null,
  intensityScale = 1.0
): void {
  const intensity = lighting.intensity * intensityScale;
  if (Math.abs(intensity) < 0.005) return;

  const { width, height, data } = imageData;
  const [ox, oy] = getLightOrigin(lighting.direction);
  const spread = Math.max(0.35, 0.65 + lighting.softness * 0.85);
  const falloffPow = Math.max(0.4, lighting.falloff);
  const warmShift = (lighting.warmth / 100) * 32 * intensityScale;
  const greenShift = warmShift * 0.25;
  const blueShift = warmShift * 0.7;
  const xOffsets = Float64Array.from({ length: width }, (_, x) => (x + 0.5) / width - ox);
  const pixelCount = width * height;
  let falloffWeights: Float64Array | undefined;
  if (pixelCount <= MAX_CACHED_LIGHT_PIXELS) {
    const key = `${width}:${height}:${ox}:${oy}:${spread}:${falloffPow}`;
    if (cachedLightFalloff?.key !== key) {
      const existingWeights = cachedLightFalloff?.weights;
      const weights = existingWeights && existingWeights.length >= pixelCount
        ? existingWeights : new Float64Array(pixelCount);
      weights.fill(-1, 0, pixelCount);
      cachedLightFalloff = { key, weights };
    }
    falloffWeights = cachedLightFalloff.weights;
  }

  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height;
    const dy = ny - oy;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p = idx * 4;
      if (data[p + 3] === 0) continue;
      const m = maskAlpha ? maskAlpha[idx] / 255 : 1;
      if (m <= 0) continue;

      let falloffWeight = falloffWeights ? falloffWeights[idx] : -1;
      if (falloffWeight === -1) {
        const dist = Math.hypot(xOffsets[x], dy) / spread;
        falloffWeight = Math.pow(Math.max(0, 1 - Math.min(1, dist)), falloffPow);
        if (falloffWeights) falloffWeights[idx] = falloffWeight;
      }
      const lightWeight = falloffWeight * m;
      if (lightWeight <= 0.001) continue;

      const boost = intensity * lightWeight;
      const gain = 1 + boost * 0.85;
      const lift = boost * 36;

      data[p] = clamp255(data[p] * gain + lift + warmShift * lightWeight);
      data[p + 1] = clamp255(data[p + 1] * gain + lift + greenShift * lightWeight);
      data[p + 2] = clamp255(data[p + 2] * gain + lift - blueShift * lightWeight);
    }
  }
}

/**
 * Separable box blur blended non-destructively through `maskAlpha`.
 */
export function applyMaskedBlurToImageData(
  imageData: ImageData,
  radius: number,
  maskAlpha?: Uint8Array | null
): void {
  const r = Math.min(25, Math.max(1, Math.round(radius)));
  const { width, height, data } = imageData;
  const temp = new Uint8ClampedArray(data.length);
  const blurred = new Uint8ClampedArray(data.length);
  const win = 2 * r + 1;

  // Horizontal pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let kx = -r; kx <= r; kx++) {
      const sx = Math.max(0, Math.min(width - 1, kx));
      const p = (row + sx) * 4;
      sr += data[p];
      sg += data[p + 1];
      sb += data[p + 2];
    }
    for (let x = 0; x < width; x++) {
      const p = (row + x) * 4;
      temp[p] = Math.round(sr / win);
      temp[p + 1] = Math.round(sg / win);
      temp[p + 2] = Math.round(sb / win);
      temp[p + 3] = data[p + 3];

      const remX = Math.max(0, x - r);
      const addX = Math.min(width - 1, x + r + 1);
      const rp = (row + remX) * 4;
      const ap = (row + addX) * 4;
      sr += data[ap] - data[rp];
      sg += data[ap + 1] - data[rp + 1];
      sb += data[ap + 2] - data[rp + 2];
    }
  }

  // Vertical pass
  for (let x = 0; x < width; x++) {
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let ky = -r; ky <= r; ky++) {
      const sy = Math.max(0, Math.min(height - 1, ky));
      const p = (sy * width + x) * 4;
      sr += temp[p];
      sg += temp[p + 1];
      sb += temp[p + 2];
    }
    for (let y = 0; y < height; y++) {
      const p = (y * width + x) * 4;
      blurred[p] = Math.round(sr / win);
      blurred[p + 1] = Math.round(sg / win);
      blurred[p + 2] = Math.round(sb / win);

      const remY = Math.max(0, y - r);
      const addY = Math.min(height - 1, y + r + 1);
      const rp = (remY * width + x) * 4;
      const ap = (addY * width + x) * 4;
      sr += temp[ap] - temp[rp];
      sg += temp[ap + 1] - temp[rp + 1];
      sb += temp[ap + 2] - temp[rp + 2];
    }
  }

  for (let i = 0, px = 0; i < data.length; i += 4, px++) {
    const w = maskAlpha ? maskAlpha[px] / 255 : 1;
    if (w <= 0) continue;
    data[i] = Math.round(data[i] + (blurred[i] - data[i]) * w);
    data[i + 1] = Math.round(data[i + 1] + (blurred[i + 1] - data[i + 1]) * w);
    data[i + 2] = Math.round(data[i + 2] + (blurred[i + 2] - data[i + 2]) * w);
  }
}

/**
 * 3x3 unsharp-style sharpen kernel blended through `maskAlpha`.
 */
export function applyMaskedSharpenToImageData(
  imageData: ImageData,
  amount: number,
  maskAlpha?: Uint8Array | null
): void {
  const strength = Math.max(0, Math.min(2, amount / 50));
  if (strength <= 0.01) return;
  const { width, height, data } = imageData;
  const src = new Uint8ClampedArray(data);

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const w = (maskAlpha ? maskAlpha[idx] / 255 : 1) * strength;
      if (w <= 0.005) continue;

      const p = idx * 4;
      const l = (idx - 1) * 4;
      const r = (idx + 1) * 4;
      const u = (idx - width) * 4;
      const d = (idx + width) * 4;

      for (let c = 0; c < 3; c++) {
        const avg = (src[l + c] + src[r + c] + src[u + c] + src[d + c]) * 0.25;
        const detail = src[p + c] - avg;
        data[p + c] = clamp255(src[p + c] + detail * w);
      }
    }
  }
}

/**
 * Smooth radial vignette blended through `maskAlpha`.
 */
export function applyVignetteToImageData(
  imageData: ImageData,
  vignette: number,
  maskAlpha?: Uint8Array | null
): void {
  if (Math.abs(vignette) < 1) return;
  const { width, height, data } = imageData;
  const strength = vignette / 100; // negative darkens edges

  for (let y = 0; y < height; y++) {
    const dy = ((y + 0.5) / height - 0.5) * 2;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const m = maskAlpha ? maskAlpha[idx] / 255 : 1;
      if (m <= 0) continue;

      const dx = ((x + 0.5) / width - 0.5) * 2;
      const r = Math.hypot(dx, dy) / 1.414;
      const falloff = Math.max(0, (r - 0.35) / 0.65);
      const factor = 1 + strength * falloff * falloff * m;
      const p = idx * 4;
      data[p] = clamp255(data[p] * factor);
      data[p + 1] = clamp255(data[p + 1] * factor);
      data[p + 2] = clamp255(data[p + 2] * factor);
    }
  }
}

/**
 * Deterministic 2D parametric rain-streak overlay blended through `maskAlpha`.
 */
export function applyRainAtmosphereToImageData(
  imageData: ImageData,
  amount: number,
  maskAlpha?: Uint8Array | null
): void {
  const strength = Math.max(0, Math.min(1, amount / 100));
  if (strength <= 0.01) return;
  const { width, height, data } = imageData;

  let seed = 133742;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const dropCount = Math.round((width * height) / 420 * (0.4 + strength * 1.1));
  for (let d = 0; d < dropCount; d++) {
    const x0 = Math.floor(rand() * width);
    const y0 = Math.floor(rand() * height);
    const len = Math.round(12 + rand() * 24 * (0.6 + strength * 0.6));
    const alpha = (0.14 + rand() * 0.28) * strength;

    for (let s = 0; s < len; s++) {
      const px = x0 - Math.round(s * 0.22);
      const py = y0 + s;
      if (px < 0 || px >= width || py < 0 || py >= height) break;
      const idx = py * width + px;
      const m = maskAlpha ? maskAlpha[idx] / 255 : 1;
      if (m <= 0) continue;

      const fade = 1 - Math.abs((s / len) - 0.5) * 1.6;
      const w = Math.max(0, alpha * fade * m);
      const p = idx * 4;
      data[p] = clamp255(data[p] + (215 - data[p]) * w);
      data[p + 1] = clamp255(data[p + 1] + (228 - data[p + 1]) * w);
      data[p + 2] = clamp255(data[p + 2] + (245 - data[p + 2]) * w);
    }
  }
}

/**
 * Executes a full non-destructive conversational edit (parametric adjustments +
 * directional light + local effects) onto `imageData` strictly within `maskAlpha`.
 */
export function applyConversationalEditToImageData(
  imageData: ImageData,
  adjustments: Partial<BasicAdjustments>,
  lighting?: DirectionalLightParams,
  effects?: LocalEffectParams,
  maskAlpha?: Uint8Array | null,
  intensityScale = 1.0
): void {
  const scaledAdj = scaleAdjustments(adjustments, intensityScale);
  if (hasActiveAdjustments(scaledAdj)) {
    applyBasicAdjustmentsToImageData(imageData, scaledAdj, maskAlpha);
  }

  if (lighting) {
    applyDirectionalLightToImageData(imageData, lighting, maskAlpha, intensityScale);
  }

  if (effects?.blur && effects.blur * intensityScale >= 0.8) {
    applyMaskedBlurToImageData(imageData, effects.blur * intensityScale, maskAlpha);
  }
  if (effects?.sharpen && effects.sharpen * intensityScale >= 1) {
    applyMaskedSharpenToImageData(imageData, effects.sharpen * intensityScale, maskAlpha);
  }
  if (effects?.vignette && Math.abs(effects.vignette * intensityScale) >= 1) {
    applyVignetteToImageData(imageData, effects.vignette * intensityScale, maskAlpha);
  }
  if (effects?.rain && effects.rain * intensityScale >= 1) {
    applyRainAtmosphereToImageData(imageData, effects.rain * intensityScale, maskAlpha);
  }
}
