import { isLocalWatercolor } from './generativeRules';
import { featherMaskInPlace } from './selection';
import { AiEditOperation, AiInpaintVariant, InpaintMode, Point, SelectionState } from './types';

export interface SegmentationResult {
  mask: Uint8Array;
  confidence: number;
  method: string;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface MaskValidation {
  valid: boolean;
  areaPixels: number;
  areaPercent: number;
  warning?: string;
  error?: string;
}

interface CachedFeatureMap {
  key: string;
  width: number;
  height: number;
  edges: Float32Array;
}

let cachedFeature: CachedFeatureMap | null = null;

/**
 * Computes and caches an edge-magnitude map for edge-aware object segmentation
 * so repeated clicks/scribbles on the same layer don't recompute gradients.
 */
function getEdgeMap(imageData: ImageData, cacheKey: string): Float32Array {
  const { width, height, data } = imageData;
  if (
    cachedFeature &&
    cachedFeature.key === cacheKey &&
    cachedFeature.width === width &&
    cachedFeature.height === height
  ) {
    return cachedFeature.edges;
  }

  const edges = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const l = (idx - 1) * 4;
      const r = (idx + 1) * 4;
      const u = (idx - width) * 4;
      const d = (idx + width) * 4;
      const gx =
        Math.abs(data[r] - data[l]) +
        Math.abs(data[r + 1] - data[l + 1]) +
        Math.abs(data[r + 2] - data[l + 2]);
      const gy =
        Math.abs(data[d] - data[u]) +
        Math.abs(data[d + 1] - data[u + 1]) +
        Math.abs(data[d + 2] - data[u + 2]);
      edges[idx] = (gx + gy) / 6;
    }
  }

  cachedFeature = { key: cacheKey, width, height, edges };
  return edges;
}

export function clearSegmentationCache(): void {
  cachedFeature = null;
}

/**
 * Edge-aware click/scribble object segmentation.
 * Reuses cached gradient features and outputs a binary/soft mask + confidence.
 */
export function segmentObjectFromPoints(
  imageData: ImageData,
  points: Point[],
  cacheKey: string,
  sensitivity = 36
): SegmentationResult {
  const { width, height, data } = imageData;
  const mask = new Uint8Array(width * height);
  if (points.length === 0) {
    return {
      mask,
      confidence: 0,
      method: 'Edge-Aware Promptable Segmentation',
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  const edges = getEdgeMap(imageData, cacheKey);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  // Compute seed color centroid from clicked/scribbled points
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let validSeeds = 0;

  for (const pt of points) {
    const sx = Math.max(0, Math.min(width - 1, Math.round(pt.x)));
    const sy = Math.max(0, Math.min(height - 1, Math.round(pt.y)));
    const p = sy * width + sx;
    if (!visited[p]) {
      visited[p] = 1;
      queue[tail++] = p;
      const i = p * 4;
      sumR += data[i];
      sumG += data[i + 1];
      sumB += data[i + 2];
      validSeeds++;
    }
  }

  if (validSeeds === 0) {
    return {
      mask,
      confidence: 0,
      method: 'Edge-Aware Promptable Segmentation',
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  const meanR = sumR / validSeeds;
  const meanG = sumG / validSeeds;
  const meanB = sumB / validSeeds;
  const maxColorDistSq = sensitivity * sensitivity * 3;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  let edgeSum = 0;

  while (head < tail) {
    const p = queue[head++];
    const i = p * 4;
    const dr = data[i] - meanR;
    const dg = data[i + 1] - meanG;
    const db = data[i + 2] - meanB;
    const distSq = dr * dr + dg * dg + db * db;
    const edgePenalty = edges[p] * 1.4;

    if (distSq + edgePenalty * edgePenalty > maxColorDistSq && head > validSeeds) {
      continue;
    }

    mask[p] = 255;
    count++;
    edgeSum += edges[p];

    const px = p % width;
    const py = (p - px) / width;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;

    if (px > 0 && !visited[p - 1]) {
      visited[p - 1] = 1;
      queue[tail++] = p - 1;
    }
    if (px < width - 1 && !visited[p + 1]) {
      visited[p + 1] = 1;
      queue[tail++] = p + 1;
    }
    if (py > 0 && !visited[p - width]) {
      visited[p - width] = 1;
      queue[tail++] = p - width;
    }
    if (py < height - 1 && !visited[p + width]) {
      visited[p + width] = 1;
      queue[tail++] = p + width;
    }
  }

  // Confidence heuristic based on region compactness & boundary clarity
  const avgEdge = count > 0 ? edgeSum / count : 0;
  const confidence = count === 0 ? 0 : Math.max(0.55, Math.min(0.98, 0.92 - avgEdge * 0.004));

  return {
    mask,
    confidence: Number(confidence.toFixed(2)),
    method: points.length > 1 ? 'Scribble Promptable Segmentation' : 'Click Promptable Segmentation',
    bounds:
      maxX >= minX && maxY >= minY
        ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
        : { x: 0, y: 0, width: 0, height: 0 },
  };
}

/**
 * Dilates (>0) or erodes (<0) a mask by `radius` pixels.
 */
export function morphMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius === 0) return new Uint8Array(mask);
  const dilate = radius > 0;
  const r = Math.min(25, Math.abs(Math.round(radius)));
  const out = new Uint8Array(mask.length);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let best = dilate ? 0 : 255;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height - 1, y + r);
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);

      for (let ny = y0; ny <= y1; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          if ((nx - x) * (nx - x) + (ny - y) * (ny - y) > r * r) continue;
          const v = mask[row + nx];
          if (dilate ? v > best : v < best) {
            best = v;
          }
        }
      }
      out[y * width + x] = best;
    }
  }
  return out;
}

/**
 * Removes isolated speckles and fills tiny 1px pinholes in a mask.
 */
export function cleanupMask(mask: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(mask);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      let neighborsOn = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (mask[(y + dy) * width + (x + dx)] >= 128) neighborsOn++;
        }
      }
      if (mask[idx] >= 128 && neighborsOn <= 1) out[idx] = 0;
      else if (mask[idx] < 128 && neighborsOn >= 6) out[idx] = 255;
    }
  }
  return out;
}

/**
 * Expands the mask slightly downward into adjacent darker shadow pixels if `includeShadow` is enabled.
 */
export function expandMaskWithShadows(
  mask: Uint8Array,
  imageData: ImageData,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(mask);
  const { data } = imageData;
  const shadowReach = 8;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (mask[idx] < 128) continue;

      for (let dy = 1; dy <= shadowReach; dy++) {
        const ny = y + dy;
        if (ny >= height) break;
        const nIdx = ny * width + x;
        if (out[nIdx] >= 128) continue;
        const p = nIdx * 4;
        const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        if (lum < 95) {
          out[nIdx] = 200;
        }
      }
    }
  }
  return out;
}

export function validateMaskForInpaint(mask: Uint8Array, width: number, height: number): MaskValidation {
  let areaPixels = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 10) areaPixels++;
  }
  const total = Math.max(1, width * height);
  const areaPercent = Number(((areaPixels / total) * 100).toFixed(2));

  if (areaPixels === 0) {
    return {
      valid: false,
      areaPixels,
      areaPercent,
      error: 'Mask is empty. Click or scribble on an object first.',
    };
  }
  if (areaPercent >= 30) {
    return {
      valid: true,
      areaPixels,
      areaPercent,
      warning: `Mask covers ${areaPercent}% of the image. Tighten it around the object to preserve nearby detail.`,
    };
  }
  return { valid: true, areaPixels, areaPercent };
}

export function createMaskPreviewDataUrl(mask: Uint8Array, width: number, height: number): string {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(width, height);
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i];
    const p = i * 4;
    img.data[p] = v;
    img.data[p + 1] = v;
    img.data[p + 2] = v;
    img.data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

/**
 * Local CPU multi-pass boundary-diffusion & texture-synthesis fallback inpainting.
 * Operates strictly on the cropped region and leaves pixels outside `mask` untouched.
 */
export function localInpaintRegion(
  cropData: Uint8ClampedArray,
  cropMask: Uint8Array,
  w: number,
  h: number,
  iterations: number,
  seed: number
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(cropData);
  const temp = new Uint8ClampedArray(cropData);

  // Seeded PRNG for subtle variant texture differences
  let rngState = seed >>> 0;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  // Initialize masked pixels with nearest valid border color
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (cropMask[idx] < 16) continue;
      // Search outward in 8 directions for nearest unmasked pixel
      let foundR = 128;
      let foundG = 128;
      let foundB = 128;
      let minD = Infinity;
      const dirs = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ];
      for (const [dx, dy] of dirs) {
        for (let step = 1; step < Math.max(w, h); step++) {
          const nx = x + dx * step;
          const ny = y + dy * step;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
          const nIdx = ny * w + nx;
          if (cropMask[nIdx] < 16) {
            if (step < minD) {
              minD = step;
              const p = nIdx * 4;
              foundR = cropData[p];
              foundG = cropData[p + 1];
              foundB = cropData[p + 2];
            }
            break;
          }
        }
      }
      const p = idx * 4;
      out[p] = foundR;
      out[p + 1] = foundG;
      out[p + 2] = foundB;
      out[p + 3] = 255;
    }
  }

  // Iterative harmonic diffusion inside masked pixels
  for (let iter = 0; iter < iterations; iter++) {
    temp.set(out);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (cropMask[idx] < 16) continue;
        const p = idx * 4;
        const l = (idx - 1) * 4;
        const r = (idx + 1) * 4;
        const u = (idx - w) * 4;
        const d = (idx + w) * 4;
        const jitter = (rand() - 0.5) * 4;
        out[p] = Math.max(0, Math.min(255, Math.round((temp[l] + temp[r] + temp[u] + temp[d]) / 4 + jitter)));
        out[p + 1] = Math.max(
          0,
          Math.min(255, Math.round((temp[l + 1] + temp[r + 1] + temp[u + 1] + temp[d + 1]) / 4 + jitter))
        );
        out[p + 2] = Math.max(
          0,
          Math.min(255, Math.round((temp[l + 2] + temp[r + 2] + temp[u + 2] + temp[d + 2]) / 4 + jitter))
        );
      }
    }
  }

  // Alpha-blend strictly according to cropMask so outside pixels remain 0 alpha on the patch canvas
  for (let i = 0; i < cropMask.length; i++) {
    const p = i * 4;
    if (cropMask[i] === 0) {
      out[p + 3] = 0;
    } else {
      out[p + 3] = cropMask[i];
    }
  }

  return out;
}

export interface RunSmartRemoveOptions {
  layerCanvas: HTMLCanvasElement;
  layerId: string;
  selection: SelectionState;
  mode: InpaintMode;
  dilation: number;
  feather: number;
  includeShadow: boolean;
  variantCount: number;
  segmentationMethod: string;
  confidence?: number;
  prompt?: string;
  signal?: AbortSignal;
  onProgress?: (pct: number, stage: string) => void;
}

export interface SamCandidate {
  mask: Uint8Array;
  confidence: number;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface SamSegmentationResponse {
  modelUsed: string;
  device: string;
  cacheHit: boolean;
  processingTimeMs: number;
  candidates: SamCandidate[];
}

export async function pngBase64ToMaskUint8(
  pngBase64: string,
  width: number,
  height: number
): Promise<Uint8Array> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Failed to decode SAM mask PNG'));
    img.src = `data:image/png;base64,${pngBase64}`;
  });
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, width, height);
  const d = ctx.getImageData(0, 0, width, height).data;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    out[i] = d[p];
  }
  return out;
}

/**
 * Calls the real Python SAM (Segment Anything) backend via /api/ai/segment.
 * Supports positive/negative point prompts and bounding-box prompts.
 */
export async function segmentWithSam(opts: {
  layerCanvas: HTMLCanvasElement;
  points?: { x: number; y: number; label: 1 | 0 }[];
  box?: [number, number, number, number];
  signal?: AbortSignal;
}): Promise<SamSegmentationResponse> {
  const { layerCanvas, points, box, signal } = opts;
  const imageBase64 = layerCanvas.toDataURL('image/png');

  const res = await fetch('/api/ai/segment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      imageBase64,
      points: points?.map((p) => [p.x, p.y]),
      labels: points?.map((p) => p.label),
      box,
      multimaskOutput: true,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      errBody.error ||
        errBody.detail ||
        `SAM segmentation failed (${res.status}). Ensure Python ai-service is running.`
    );
  }

  const data = await res.json();
  const candidates: SamCandidate[] = [];
  for (const cand of data.candidates || []) {
    const mask = await pngBase64ToMaskUint8(
      cand.maskBase64,
      layerCanvas.width,
      layerCanvas.height
    );
    candidates.push({
      mask,
      confidence: cand.confidence,
      bounds: cand.bounds,
    });
  }

  return {
    modelUsed: data.modelUsed,
    device: data.device,
    cacheHit: Boolean(data.cacheHit),
    processingTimeMs: data.processingTimeMs,
    candidates,
  };
}

interface InpaintResponse {
  route?: string;
  isGenerative?: boolean;
  modelUsed?: string;
  region: { x: number; y: number; width: number; height: number };
  inferenceResolution?: { width: number; height: number };
  processingTimeMs?: number;
  patchPngBase64: string;
  aiFootprintEstimate?: string;
  fallbackReason?: string;
  barelyChanged?: boolean;
}

interface InpaintRun {
  json: InpaintResponse;
  engineName: string;
  patchCanvas: HTMLCanvasElement;
  elapsedMs: number;
}

/** 'yes' once the person agrees, for this browser tab, to use the borrowed GPU. */
export const GPU_CONSENT_KEY = 'lumina-gpu-consent';

async function requestInpaint(body: object, signal?: AbortSignal, permitRemote = true): Promise<InpaintRun> {
  const allowRemoteGpu =
    permitRemote && typeof sessionStorage !== 'undefined' && sessionStorage.getItem(GPU_CONSENT_KEY) === 'yes';
  const t0 = performance.now();
  const res = await fetch('/api/ai/inpaint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ ...body, allowRemoteGpu }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      errBody.error ||
        errBody.detail ||
        `Inpainting failed (${res.status}). Ensure Python ai-service is running on port 8000.`
    );
  }

  const json = (await res.json()) as InpaintResponse;
  let engineName = 'LaMa';
  if (json.route === 'sdxl') engineName = 'SDXL';
  if (json.route === 'stability') engineName = 'Stability AI';

  const patchImg = new Image();
  await new Promise<void>((resolve, reject) => {
    patchImg.onload = () => resolve();
    patchImg.onerror = () => reject(new Error('Failed to decode inpainting patch PNG'));
    patchImg.src = `data:image/png;base64,${json.patchPngBase64}`;
  });

  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = json.region.width;
  patchCanvas.height = json.region.height;
  patchCanvas.getContext('2d')!.drawImage(patchImg, 0, 0, json.region.width, json.region.height);

  const elapsedMs = json.processingTimeMs || Math.max(1, Math.round(performance.now() - t0));
  return { json, engineName, patchCanvas, elapsedMs };
}

export interface GenerativeEditOptions {
  layerCanvas: HTMLCanvasElement;
  layerId: string;
  mask: Uint8Array;
  kind: 'replace' | 'add' | 'restyle';
  prompt: string;
  label: string;
  signal?: AbortSignal;
  /** Called when the model left the area looking almost as it was. */
  onBarelyChanged?: () => void;
}

/** Applies a prompted restyle, addition, or replacement to the confirmed area. */
export async function runGenerativeEdit(opts: GenerativeEditOptions): Promise<AiEditOperation> {
  const { layerCanvas, mask, kind, prompt } = opts;
  const { width, height } = layerCanvas;
  const validation = validateMaskForInpaint(mask, width, height);
  if (!validation.valid) throw new Error(validation.error || 'Invalid mask');

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = width;
  maskCanvas.height = height;
  const mctx = maskCanvas.getContext('2d')!;
  const image = mctx.createImageData(width, height);
  for (let i = 0; i < mask.length; i++) {
    image.data.fill(mask[i], i * 4, i * 4 + 3);
    image.data[i * 4 + 3] = 255;
  }
  mctx.putImageData(image, 0, 0);

  const seed = Math.floor(Math.random() * 1_000_000);
  const watercolor = isLocalWatercolor(kind, prompt);
  const feather = kind === 'restyle' ? 0 : 4;
  const mode = watercolor ? 'fast' : 'quality';
  const { json, patchCanvas, elapsedMs } = await requestInpaint(
    {
      imageBase64: layerCanvas.toDataURL('image/png'),
      maskBase64: maskCanvas.toDataURL('image/png'),
      dilation: 0,
      feather,
      mode,
      task: kind,
      prompt,
      seed,
    },
    opts.signal,
    !watercolor
  );
  if (watercolor && json.route !== 'watercolor') {
    throw new Error('Restart the local AI service to enable the watercolor filter.');
  }
  if (json.barelyChanged) opts.onBarelyChanged?.();
  const size = json.inferenceResolution ?? json.region;
  return {
    id: crypto.randomUUID(),
    kind,
    operationName: opts.label,
    prompt,
    enabled: true,
    targetLayerId: opts.layerId,
    region: json.region,
    maskData: new Uint8Array(mask),
    maskPreviewUrl: createMaskPreviewDataUrl(mask, width, height),
    maskAreaPercent: validation.areaPercent,
    segmentationMethod: 'Confirmed by you',
    inpaintingModel: json.modelUsed ?? 'SDXL',
    processingMode: mode,
    parameters: { dilation: 0, feather, includeShadow: false },
    seed,
    processingTimeMs: elapsedMs,
    resolutionProcessed: `${size.width}×${size.height}px`,
    isGenerative: json.isGenerative ?? true,
    aiFootprintEstimate: json.aiFootprintEstimate ?? (watercolor ? 'Local CPU filter' : 'Generative AI on GPU'),
    status: 'completed',
    variants: [{ id: crypto.randomUUID(), seed, label: 'Result', patchCanvas }],
    activeVariantIndex: 0,
    createdAt: Date.now(),
    ...(kind === 'restyle' && { opacity: 1 }),
  };
}

export async function runSmartRemovePipeline(opts: RunSmartRemoveOptions): Promise<AiEditOperation> {
  const { layerCanvas, selection, mode, dilation, feather, includeShadow, signal, onProgress } = opts;
  const docW = layerCanvas.width;
  const docH = layerCanvas.height;
  const lctx = layerCanvas.getContext('2d')!;
  const fullImg = lctx.getImageData(0, 0, docW, docH);

  onProgress?.(15, 'Preparing mask...');
  let preparedMask: Uint8Array = new Uint8Array(selection.mask);
  if (dilation !== 0) {
    preparedMask = morphMask(preparedMask, docW, docH, dilation);
  }
  if (includeShadow) {
    preparedMask = expandMaskWithShadows(preparedMask, fullImg, docW, docH);
  }
  if (feather > 0) {
    featherMaskInPlace(preparedMask, docW, docH, feather);
  }

  const validation = validateMaskForInpaint(preparedMask, docW, docH);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid mask');
  }

  // Send the prepared mask without applying dilation or feathering a second time.
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = docW;
  maskCanvas.height = docH;
  const mctx = maskCanvas.getContext('2d')!;
  const mImg = mctx.createImageData(docW, docH);
  for (let i = 0; i < preparedMask.length; i++) {
    const v = preparedMask[i];
    const p = i * 4;
    mImg.data[p] = v;
    mImg.data[p + 1] = v;
    mImg.data[p + 2] = v;
    mImg.data[p + 3] = 255;
  }
  mctx.putImageData(mImg, 0, 0);

  if (signal?.aborted) {
    throw new DOMException('Smart Remove cancelled', 'AbortError');
  }

  const baseSeed = Math.floor(Math.random() * 1_000_000);
  const count = Math.max(1, Math.min(3, Math.round(opts.variantCount)));
  const imageBase64 = layerCanvas.toDataURL('image/png');
  const maskBase64 = maskCanvas.toDataURL('image/png');
  const runs: InpaintRun[] = [];
  let requestMode = mode;
  for (let i = 0; i < count; i++) {
    onProgress?.(
      45 + Math.round((45 * i) / count),
      count > 1 ? `Running inpainting (${i + 1}/${count})...` : 'Running inpainting...'
    );
    try {
      const run = await requestInpaint(
        { imageBase64, maskBase64, dilation: 0, feather: 0, mode: requestMode, seed: baseSeed + i, variantIndex: i },
        signal
      );
      runs.push(run);
      // Do not retry an engine that already failed for this edit.
      if (run.json.fallbackReason) requestMode = 'balanced';
    } catch (err) {
      // Keep finished variants if a later one fails. Cancelling discards the edit.
      if (signal?.aborted || runs.length === 0) throw err;
      break;
    }
  }

  const { json, engineName } = runs[0];
  const region = json.region;
  const engines = [...new Set(runs.map((run) => run.json.modelUsed || run.engineName))].join(' / ');
  const fallbackReason = runs.find((run) => run.json.fallbackReason)?.json.fallbackReason;
  const processedSize = json.inferenceResolution ?? region;
  const footprint = json.aiFootprintEstimate || '~0.015 g CO2eq (Local LaMa)';

  onProgress?.(95, 'Finalizing non-destructive edit...');
  const processingTimeMs = runs.reduce((total, run) => total + run.elapsedMs, 0);

  return {
    id: crypto.randomUUID(),
    kind: 'smart-remove',
    operationName: `Smart Remove (${engineName})`,
    prompt: opts.prompt,
    enabled: true,
    targetLayerId: opts.layerId,
    region,
    maskData: preparedMask,
    maskPreviewUrl: createMaskPreviewDataUrl(preparedMask, docW, docH),
    maskAreaPercent: validation.areaPercent,
    segmentationMethod: opts.segmentationMethod,
    confidence: opts.confidence,
    inpaintingModel: fallbackReason ? `${engines} · ${fallbackReason}` : engines,
    processingMode: mode,
    parameters: { dilation, feather, includeShadow },
    seed: baseSeed,
    processingTimeMs,
    resolutionProcessed: `${processedSize.width}×${processedSize.height}px`,
    isGenerative: true,
    aiFootprintEstimate: runs.length > 1 ? `${runs.length} fills, each ${footprint}` : footprint,
    status: 'completed',
    variants: runs.map((run, i) => ({
      id: crypto.randomUUID(),
      seed: baseSeed + i,
      patchCanvas: run.patchCanvas,
      label: runs.length > 1 ? `${run.engineName} ${i + 1}` : `${run.engineName} Output`,
    })),
    activeVariantIndex: 0,
    createdAt: Date.now(),
  };
}

function uint8ToBase64(arr: Uint8Array | Uint8ClampedArray): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    binary += String.fromCharCode(...arr.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
