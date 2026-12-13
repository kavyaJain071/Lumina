import {
  LocatedInstance,
  LocateResult,
  locateObjects,
  LocateUnavailableError,
  pickInstances,
  RegionNotFoundError,
} from './locate';
import { RegionSpec, SelectionState, SpatialTarget } from './types';

export interface ResolvedRegionResult {
  mask: Uint8Array;
  label: string;
  usedAiModel: boolean;
  modelUsed?: string;
  method: string;
  cacheHit: boolean;
}

const locateCache = new Map<string, LocateResult>();

export function clearRegionMaskCache(): void {
  locateCache.clear();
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
 * Colour and position guess for the sky, used only when the AI service is offline.
 * Other things are never guessed: editing the wrong area is worse than saying so.
 */
function createHeuristicSkyMask(layerCanvas: HTMLCanvasElement): Uint8Array {
  const w = layerCanvas.width;
  const h = layerCanvas.height;
  const data = layerCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const posWeight = 1 - smoothstep(0.35, 0.68, y / h);
    if (posWeight <= 0.01) continue;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = (row + x) * 4;
      const lum = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) / 255;
      const blueBias = data[p + 2] >= data[p] - 15 ? 1 : 0.45;
      mask[row + x] = clamp255(posWeight * (0.4 + 0.6 * smoothstep(0.22, 0.55, lum)) * blueBias * 255);
    }
  }
  return mask;
}

function unionMasks(instances: LocatedInstance[], length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (const { mask } of instances) {
    for (let i = 0; i < length; i++) if (mask[i] > out[i]) out[i] = mask[i];
  }
  return out;
}

type NamedRegion = Extract<RegionSpec, { type: 'semantic' | 'object' }>;

/** Things that come one at a time, so a position picks one instead of cutting it. */
function isCountable(spec: RegionSpec): boolean {
  if (spec.type === 'object') return true;
  return spec.type === 'semantic' && (spec.target === 'person' || spec.target === 'face');
}

async function resolveNamedRegion(
  spec: NamedRegion,
  layerCanvas: HTMLCanvasElement,
  stateKey: string,
  signal?: AbortSignal,
  position?: SpatialTarget
): Promise<ResolvedRegionResult> {
  const w = layerCanvas.width;
  const h = layerCanvas.height;
  const target = spec.type === 'semantic' ? spec.target : undefined;
  const inverted = target === 'background';
  const query =
    spec.type === 'object' ? spec.query
    : target === 'background' || target === 'foreground' || target === 'subject' ? 'subject'
    : spec.target;
  const cacheKey = `${stateKey}:${w}x${h}:${query}`;

  let found = locateCache.get(cacheKey);
  const cacheHit = Boolean(found);
  if (!found) {
    try {
      found = await locateObjects(layerCanvas, query, signal);
      locateCache.set(cacheKey, found);
    } catch (err) {
      if (!(err instanceof LocateUnavailableError) || target !== 'sky') throw err;
      return {
        mask: createHeuristicSkyMask(layerCanvas),
        label: 'sky (approximate)',
        usedAiModel: false,
        method: 'Colour guess (AI service offline)',
        cacheHit: false,
      };
    }
  }

  // The sky and the main subject are one region even when detected in pieces.
  const wholeRegion = query === 'subject' || query === 'sky';
  const chosen = wholeRegion
    ? found.instances
    : pickInstances(found.instances, { query, plural: spec.plural, position, instance: spec.instance });
  if (chosen.length === 0) throw new RegionNotFoundError(query);

  const mask = unionMasks(chosen, w * h);
  if (inverted) {
    for (let i = 0; i < mask.length; i++) mask[i] = 255 - mask[i];
  }
  return {
    mask,
    label: target ?? query,
    usedAiModel: true,
    modelUsed: `${found.modelUsed} (${found.device})`,
    method: inverted ? 'Detected subject, inverted' : 'Detected and segmented by name',
    cacheHit,
  };
}

/** A spatial mask measured across the region's own extent: "left half of the sky". */
function spatialWithin(region: Uint8Array, width: number, height: number, target: SpatialTarget): Uint8Array {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (region[y * width + x] <= 127) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return new Uint8Array(width * height);
  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  const local = createSpatialMask(boxWidth, boxHeight, target);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < boxHeight; y++) {
    out.set(local.subarray(y * boxWidth, (y + 1) * boxWidth), (minY + y) * width + minX);
  }
  return out;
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

  if (spec.type === 'semantic' || spec.type === 'object') {
    return resolveNamedRegion(spec, layerCanvas, stateKey, signal);
  }

  // "The person on the right" picks a person; "left half of the sky" splits the sky.
  if (spec.op === 'intersect' && spec.right.type === 'spatial') {
    if (isCountable(spec.left)) {
      const picked = await resolveNamedRegion(spec.left as NamedRegion, layerCanvas, stateKey, signal, spec.right.target);
      return { ...picked, label: `${picked.label} (${spec.right.target.replace('_', ' ')})` };
    }
    if (spec.left.type === 'semantic') {
      const base = await resolveNamedRegion(spec.left, layerCanvas, stateKey, signal);
      return {
        ...base,
        mask: combineRegionMasks('intersect', base.mask, spatialWithin(base.mask, w, h, spec.right.target)),
        label: `${spec.right.target.replace('_', ' ')} of ${base.label}`,
      };
    }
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
