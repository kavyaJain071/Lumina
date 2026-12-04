import { segmentWithSam } from './smartRemove';
import { RegionSpec, SelectionState, SemanticTarget, SpatialTarget } from './types';

export interface ResolvedRegionResult {
  mask: Uint8Array;
  label: string;
  usedAiModel: boolean;
  modelUsed?: string;
  method: string;
  cacheHit: boolean;
}

const semanticMaskCache = new Map<string, { mask: Uint8Array; usedAiModel: boolean; modelUsed?: string; method: string }>();

export function clearRegionMaskCache(): void {
  semanticMaskCache.clear();
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-6)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates a soft-feathered spatial mask (0..255) for any spatial region target.
 */
export function createSpatialMask(width: number, height: number, target: SpatialTarget): Uint8Array {
  const mask = new Uint8Array(width * height);
  const feather = 0.08;

  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const nx = (x + 0.5) / width;
      let w = 0;

      switch (target) {
        case 'left_half':
          w = 1 - smoothstep(0.5 - feather, 0.5 + feather, nx);
          break;
        case 'right_half':
          w = smoothstep(0.5 - feather, 0.5 + feather, nx);
          break;
        case 'top_half':
          w = 1 - smoothstep(0.5 - feather, 0.5 + feather, ny);
          break;
        case 'bottom_half':
          w = smoothstep(0.5 - feather, 0.5 + feather, ny);
          break;
        case 'top_left':
          w = (1 - smoothstep(0.5 - feather, 0.5 + feather, nx)) * (1 - smoothstep(0.5 - feather, 0.5 + feather, ny));
          break;
        case 'top_right':
          w = smoothstep(0.5 - feather, 0.5 + feather, nx) * (1 - smoothstep(0.5 - feather, 0.5 + feather, ny));
          break;
        case 'bottom_left':
          w = (1 - smoothstep(0.5 - feather, 0.5 + feather, nx)) * smoothstep(0.5 - feather, 0.5 + feather, ny);
          break;
        case 'bottom_right':
          w = smoothstep(0.5 - feather, 0.5 + feather, nx) * smoothstep(0.5 - feather, 0.5 + feather, ny);
          break;
        case 'left_third':
          w = 1 - smoothstep(0.33 - feather, 0.33 + feather, nx);
          break;
        case 'right_third':
          w = smoothstep(0.67 - feather, 0.67 + feather, nx);
          break;
        case 'center_third':
          w = smoothstep(0.33 - feather, 0.33 + feather, nx) * (1 - smoothstep(0.67 - feather, 0.67 + feather, nx));
          break;
        case 'top_third':
          w = 1 - smoothstep(0.33 - feather, 0.33 + feather, ny);
          break;
        case 'bottom_third':
          w = smoothstep(0.67 - feather, 0.67 + feather, ny);
          break;
        case 'middle_third':
          w = smoothstep(0.33 - feather, 0.33 + feather, ny) * (1 - smoothstep(0.67 - feather, 0.67 + feather, ny));
          break;
        case 'center': {
          const dx = (nx - 0.5) / 0.35;
          const dy = (ny - 0.5) / 0.35;
          const dist = Math.hypot(dx, dy);
          w = 1 - smoothstep(0.65, 1.15, dist);
          break;
        }
      }

      mask[row + x] = clamp255(w * 255);
    }
  }
  return mask;
}

/**
 * Combines two region masks using intersect, union, or exclude algebra.
 */
export function combineRegionMasks(
  op: 'intersect' | 'union' | 'exclude',
  maskA: Uint8Array,
  maskB: Uint8Array
): Uint8Array {
  const out = new Uint8Array(maskA.length);
  for (let i = 0; i < maskA.length; i++) {
    if (op === 'intersect') {
      out[i] = Math.min(maskA[i], maskB[i]);
    } else if (op === 'union') {
      out[i] = Math.max(maskA[i], maskB[i]);
    } else {
      out[i] = clamp255(maskA[i] * (1 - maskB[i] / 255));
    }
  }
  return out;
}

/**
 * Fast parametric heuristic fallback when SAM is offline or unavailable.
 */
function createHeuristicSemanticMask(
  layerCanvas: HTMLCanvasElement,
  target: SemanticTarget
): Uint8Array {
  const w = layerCanvas.width;
  const h = layerCanvas.height;
  const ctx = layerCanvas.getContext('2d')!;
  const data = ctx.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);

  if (target === 'sky') {
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      const posWeight = 1 - smoothstep(0.35, 0.68, ny);
      if (posWeight <= 0.01) continue;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const p = (row + x) * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const blueBias = b >= r - 15 ? 1 : 0.45;
        const brightBias = smoothstep(0.22, 0.55, lum);
        mask[row + x] = clamp255(posWeight * (0.4 + 0.6 * brightBias) * blueBias * 255);
      }
    }
    return mask;
  }

  if (target === 'face') {
    for (let y = 0; y < h; y++) {
      const ny = y / h;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const nx = x / w;
        const p = (row + x) * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const isSkin = r > 80 && g > 45 && b > 25 && r > g && r > b && Math.abs(r - g) > 12;
        const centerDist = Math.hypot((nx - 0.5) / 0.35, (ny - 0.38) / 0.35);
        const spatial = 1 - smoothstep(0.6, 1.2, centerDist);
        mask[row + x] = clamp255((isSkin ? 0.9 : 0.25) * spatial * 255);
      }
    }
    return mask;
  }

  // Subject / Person / Foreground: center-weighted salient region; Background = inverse
  const isBg = target === 'background';
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w;
      const dist = Math.hypot((nx - 0.5) / 0.34, (ny - 0.52) / 0.38);
      const fg = 1 - smoothstep(0.55, 1.05, dist);
      mask[row + x] = clamp255((isBg ? 1 - fg : fg) * 255);
    }
  }
  return mask;
}

async function resolveSemanticMask(
  layerCanvas: HTMLCanvasElement,
  stateKey: string,
  target: SemanticTarget,
  signal?: AbortSignal
): Promise<{ mask: Uint8Array; usedAiModel: boolean; modelUsed?: string; method: string; cacheHit: boolean }> {
  const w = layerCanvas.width;
  const h = layerCanvas.height;
  const cacheKey = `${stateKey}:${w}x${h}:${target}`;
  const cached = semanticMaskCache.get(cacheKey);
  if (cached) {
    return { ...cached, mask: new Uint8Array(cached.mask), cacheHit: true };
  }

  // Background reuses inverse of subject mask if cached
  if (target === 'background') {
    const subjKey = `${stateKey}:${w}x${h}:subject`;
    const subjCached = semanticMaskCache.get(subjKey);
    if (subjCached) {
      const inv = new Uint8Array(subjCached.mask.length);
      for (let i = 0; i < inv.length; i++) inv[i] = 255 - subjCached.mask[i];
      semanticMaskCache.set(cacheKey, {
        mask: inv,
        usedAiModel: subjCached.usedAiModel,
        modelUsed: subjCached.modelUsed,
        method: `${subjCached.method} (Inverted Subject)`,
      });
      return {
        mask: new Uint8Array(inv),
        usedAiModel: subjCached.usedAiModel,
        modelUsed: subjCached.modelUsed,
        method: `${subjCached.method} (Inverted Subject)`,
        cacheHit: true,
      };
    }
  }

  // Try Phase 3 SAM service first for genuine AI semantic segmentation
  try {
    let points: { x: number; y: number; label: 1 | 0 }[];
    if (target === 'sky') {
      points = [
        { x: Math.round(w * 0.5), y: Math.round(h * 0.14), label: 1 },
        { x: Math.round(w * 0.25), y: Math.round(h * 0.14), label: 1 },
        { x: Math.round(w * 0.5), y: Math.round(h * 0.78), label: 0 },
      ];
    } else if (target === 'face') {
      points = [{ x: Math.round(w * 0.5), y: Math.round(h * 0.34), label: 1 }];
    } else {
      // subject / person / foreground / background (via inverted subject)
      points = [
        { x: Math.round(w * 0.5), y: Math.round(h * 0.5), label: 1 },
        { x: Math.round(w * 0.05), y: Math.round(h * 0.05), label: 0 },
      ];
    }

    const samRes = await segmentWithSam({ layerCanvas, points, signal });
    const best = samRes.candidates[0];
    if (best && best.mask.length === w * h) {
      let finalMask = best.mask;
      if (target === 'background') {
        const inv = new Uint8Array(best.mask.length);
        for (let i = 0; i < inv.length; i++) inv[i] = 255 - best.mask[i];
        finalMask = inv;
      }
      const entry = {
        mask: finalMask,
        usedAiModel: true,
        modelUsed: `${samRes.modelUsed} (${samRes.device})`,
        method: target === 'background' ? 'SAM Inverted Subject Mask' : 'SAM Semantic Mask',
      };
      semanticMaskCache.set(cacheKey, entry);
      return { ...entry, mask: new Uint8Array(finalMask), cacheHit: false };
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Fall back gracefully to local heuristic mask if AI service is unavailable
  }

  const fallbackMask = createHeuristicSemanticMask(layerCanvas, target);
  const entry = {
    mask: fallbackMask,
    usedAiModel: false,
    method: 'Local Spatial/Color Heuristic (Fallback)',
  };
  semanticMaskCache.set(cacheKey, entry);
  return { ...entry, mask: new Uint8Array(fallbackMask), cacheHit: false };
}

/**
 * Resolves any global, spatial, semantic, or combined RegionSpec into a Uint8Array mask (0..255).
 */
export async function resolveRegionToMask(
  spec: RegionSpec,
  layerCanvas: HTMLCanvasElement,
  stateKey: string,
  currentSelection: SelectionState | null,
  signal?: AbortSignal
): Promise<ResolvedRegionResult> {
  const w = layerCanvas.width;
  const h = layerCanvas.height;

  if (spec.type === 'tonal') {
    const pixels = layerCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) {
      const p = i * 4;
      const luma = (0.2126 * pixels[p] + 0.7152 * pixels[p + 1] + 0.0722 * pixels[p + 2]) / 255;
      const weight = spec.target === 'shadows' ? 1 - 2 * luma : 2 * luma - 1;
      mask[i] = Math.round(Math.max(0, weight) * pixels[p + 3]);
    }
    return { mask, label: spec.target, usedAiModel: false, method: 'Luminance mask', cacheHit: false };
  }

  if (spec.type === 'global') {
    if (spec.target === 'current_selection') {
      return {
        mask: currentSelection?.active ? new Uint8Array(currentSelection.mask) : new Uint8Array(w * h),
        label: 'Current Selection',
        usedAiModel: false,
        method: 'Active Selection Mask',
        cacheHit: true,
      };
    }
    const mask = new Uint8Array(w * h);
    mask.fill(255);
    return {
      mask,
      label: spec.target === 'current_layer' ? 'Current Layer' : 'Entire Image',
      usedAiModel: false,
      method: 'Global Full-Frame',
      cacheHit: true,
    };
  }

  if (spec.type === 'spatial') {
    return {
      mask: createSpatialMask(w, h, spec.target),
      label: spec.target.replace('_', ' '),
      usedAiModel: false,
      method: 'Parametric Spatial Gradient',
      cacheHit: false,
    };
  }

  if (spec.type === 'semantic') {
    const res = await resolveSemanticMask(layerCanvas, stateKey, spec.target, signal);
    return {
      ...res,
      label: spec.target,
    };
  }

  // Combined region (intersect, union, exclude)
  const leftRes = await resolveRegionToMask(spec.left, layerCanvas, stateKey, currentSelection, signal);
  const rightRes = await resolveRegionToMask(spec.right, layerCanvas, stateKey, currentSelection, signal);
  const combinedMask = combineRegionMasks(spec.op, leftRes.mask, rightRes.mask);

  return {
    mask: combinedMask,
    label: `${leftRes.label} ${spec.op} ${rightRes.label}`,
    usedAiModel: leftRes.usedAiModel || rightRes.usedAiModel,
    modelUsed: leftRes.modelUsed || rightRes.modelUsed,
    method: `${leftRes.method} + ${rightRes.method}`,
    cacheHit: leftRes.cacheHit && rightRes.cacheHit,
  };
}
