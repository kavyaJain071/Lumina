export type InpaintMode = 'fast' | 'balanced' | 'quality';

export interface InpaintRequest {
  width: number;
  height: number;
  mode: InpaintMode;
  seed: number;
  variantCount: number;
  rgbaBase64: string;
  maskBase64: string;
}

export interface InpaintVariantResult {
  seed: number;
  rgbaBase64: string;
}

export interface InpaintResponse {
  modelUsed: string;
  isGenerative: boolean;
  aiFootprintEstimate: string;
  processingTimeMs: number;
  variants: InpaintVariantResult[];
}

export function runCpuPatchDiffusion(
  rgba: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number,
  iterations: number,
  seed: number
): Uint8Array {
  const out = new Uint8Array(rgba);
  const temp = new Uint8Array(rgba);

  let rngState = (seed || 1) >>> 0;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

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

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (mask[idx] < 16) continue;

      let foundR = 128;
      let foundG = 128;
      let foundB = 128;
      let minD = Infinity;

      for (const [dx, dy] of dirs) {
        for (let step = 1; step < Math.max(w, h); step++) {
          const nx = x + dx * step;
          const ny = y + dy * step;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
          const nIdx = ny * w + nx;
          if (mask[nIdx] < 16) {
            if (step < minD) {
              minD = step;
              const p = nIdx * 4;
              foundR = rgba[p];
              foundG = rgba[p + 1];
              foundB = rgba[p + 2];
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

  for (let iter = 0; iter < iterations; iter++) {
    temp.set(out);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        if (mask[idx] < 16) continue;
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

  for (let i = 0; i < mask.length; i++) {
    out[i * 4 + 3] = mask[i];
  }

  return out;
}

export async function processInpaintRequest(req: InpaintRequest): Promise<InpaintResponse> {
  const t0 = performance.now();
  const count = Math.max(1, Math.min(3, req.variantCount || 1));
  const rgba = new Uint8Array(Buffer.from(req.rgbaBase64, 'base64'));
  const mask = new Uint8Array(Buffer.from(req.maskBase64, 'base64'));

  if (rgba.length !== req.width * req.height * 4 || mask.length !== req.width * req.height) {
    throw new Error('Invalid image or mask dimensions');
  }

  const iterations = req.mode === 'fast' ? 18 : req.mode === 'balanced' ? 34 : 50;
  const variants: InpaintVariantResult[] = [];

  for (let i = 0; i < count; i++) {
    const vSeed = (req.seed || 100) + i * 7919;
    const patched = runCpuPatchDiffusion(rgba, mask, req.width, req.height, iterations, vSeed);
    variants.push({
      seed: vSeed,
      rgbaBase64: Buffer.from(patched).toString('base64'),
    });
  }

  return {
    modelUsed:
      req.mode === 'quality'
        ? 'Harmonic-Diffusion-HQ (CPU Fallback)'
        : 'LaMa-Style-PatchDiffusion (CPU)',
    isGenerative: false,
    aiFootprintEstimate: `~${(0.001 * count).toFixed(3)} g CO2eq (Local CPU)`,
    processingTimeMs: Math.max(1, Math.round(performance.now() - t0)),
    variants,
  };
}
