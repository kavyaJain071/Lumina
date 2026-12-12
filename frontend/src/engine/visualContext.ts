export interface VisualSubject {
  id: string;
  type: string;
  description: string;
  position: { x: number; y: number; width: number; height: number };
  position_label: string;
  confidence: number;
}

export interface VisualRegion {
  id: string;
  type: string;
  description: string;
  confidence: number;
}

export interface VisualContext {
  image_id: string;
  image_hash: string;
  cacheHit: boolean;
  processingTimeMs: number;
  scene_summary: string;
  scene_type: string;
  orientation: 'portrait' | 'landscape' | 'square';
  subjects: VisualSubject[];
  regions: VisualRegion[];
  relationships: string[];
  lighting: {
    mean_luminance: number;
    exposure: string;
    contrast: string;
    temperature: string;
    subject_vs_background_diff_pct: number;
    highlight_clip_pct: number;
    shadow_crush_pct: number;
  };
  color_profile: {
    dominant_colors: Array<{ hex: string; name: string; sharePercent: number }>;
    warmth_delta: number;
  };
  composition: {
    width: number;
    height: number;
    sharpness_variance: number;
  };
  uncertainties: string[];
}

const contextCache = new Map<string, VisualContext>();

export function clearVisualContextCache(): void {
  contextCache.clear();
}

export function getCachedVisualContext(docId: string, stateSig: string): VisualContext | null {
  return contextCache.get(`${docId}:${stateSig}`) ?? null;
}

/**
 * Downscales large working canvases before sending to /api/ai/analyze-image
 * so visual understanding stays fast and memory-safe.
 */
function encodeAnalysisCanvas(canvas: HTMLCanvasElement, maxDim = 768): string {
  const scale = Math.min(1, maxDim / Math.max(1, canvas.width, canvas.height));
  if (scale >= 1) {
    return canvas.toDataURL('image/jpeg', 0.88);
  }
  const c = document.createElement('canvas');
  c.width = Math.max(32, Math.round(canvas.width * scale));
  c.height = Math.max(32, Math.round(canvas.height * scale));
  c.getContext('2d')!.drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}

export async function getOrAnalyzeVisualContext(
  docId: string,
  stateSig: string,
  workingCanvas: HTMLCanvasElement,
  signal?: AbortSignal
): Promise<VisualContext> {
  const key = `${docId}:${stateSig}`;
  const cached = contextCache.get(key);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  try {
    const res = await fetch('/api/ai/analyze-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        imageBase64: encodeAnalysisCanvas(workingCanvas),
        documentId: docId,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as VisualContext;
      contextCache.set(key, data);
      return data;
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
  }

  // Honest local pixel-stats fallback if backend vision service is unavailable
  const ctx2d = workingCanvas.getContext('2d');
  const w = workingCanvas.width;
  const h = workingCanvas.height;
  let meanLuma = 128;
  let warmth = 0;
  if (ctx2d) {
    const d = ctx2d.getImageData(0, 0, w, h).data;
    let sumL = 0;
    let sumW = 0;
    const step = Math.max(1, Math.floor(d.length / 4 / 4000));
    let n = 0;
    for (let i = 0; i < d.length; i += 4 * step) {
      sumL += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      sumW += d[i] - d[i + 2];
      n++;
    }
    if (n > 0) {
      meanLuma = sumL / n;
      warmth = sumW / n;
    }
  }
  const fallback: VisualContext = {
    image_id: docId,
    image_hash: stateSig,
    cacheHit: false,
    processingTimeMs: 1,
    scene_summary: `${w}x${h} image (local pixel summary; backend vision service unavailable)`,
    scene_type: meanLuma < 60 ? 'night_or_low_light' : 'general',
    orientation: h > w ? 'portrait' : w > h ? 'landscape' : 'square',
    subjects: [],
    regions: [{ id: 'background_1', type: 'background', description: 'Full frame', confidence: 0.6 }],
    relationships: [],
    lighting: {
      mean_luminance: Math.round(meanLuma * 10) / 10,
      exposure: meanLuma < 82 ? 'underexposed / dark' : meanLuma > 180 ? 'overexposed / bright' : 'balanced',
      contrast: 'moderate contrast',
      temperature: warmth > 14 ? 'warm' : warmth < -14 ? 'cool' : 'neutral',
      subject_vs_background_diff_pct: 0,
      highlight_clip_pct: 0,
      shadow_crush_pct: 0,
    },
    color_profile: { dominant_colors: [], warmth_delta: Math.round(warmth * 10) / 10 },
    composition: { width: w, height: h, sharpness_variance: 0 },
    uncertainties: ['Backend vision service was unavailable; only basic global luminance/color was measured.'],
  };
  contextCache.set(key, fallback);
  return fallback;
}

export function isVisualQuestion(command: string): boolean {
  const t = command.trim().toLowerCase();
  if (!t) return false;
  const request = t.match(/^(?:(?:hey|uh|um|please)[,\s]+)*(?:(?:can|could|would|will) you\s+(?:please[,\s]+)?)?(\w+)/);
  const editVerb = /^(add|apply|blur|brighten|change|cool|crop|darken|decrease|delete|draw|edit|erase|fix|generate|improve|increase|lift|make|redo|reduce|remove|replace|resize|rotate|sharpen|transform|turn|undo|warm)$/;
  if (/^do something\b/.test(t) || (request && editVerb.test(request[1]))) return false;
  if (/^(what|where|who|why|how|is|are|does|do|can you describe|describe|tell me)\b/.test(t)) {
    // Exclude "how do I..." or edit imperatives like "make it..."
    if (!/\b(make|brighten|darken|warm|cool|increase|decrease|reduce|remove|erase|add|blur|sharpen)\b/.test(t) || t.endsWith('?')) {
      return true;
    }
  }
  return t.endsWith('?');
}

export function answerVisualQuestion(question: string, ctx: VisualContext): string {
  const q = question.toLowerCase();
  const parts: string[] = [];

  if (/\b(subject|who|what is in|main|where)\b/.test(q)) {
    if (ctx.subjects.length > 0) {
      const s = ctx.subjects[0];
      parts.push(
        `Primary detected region: ${s.description} at ${s.position_label} (${Math.round(s.confidence * 100)}% confidence).`
      );
    } else {
      parts.push('No single high-contrast focal subject was clearly isolated from the background.');
    }
    if (ctx.regions.some((r) => r.type === 'sky')) {
      parts.push('A sky region is visible in the upper frame.');
    }
  }

  if (/\b(light|dark|bright|exposure|contrast|shadow|highlight|color|warm|cool|describe)\b/.test(q) || parts.length === 0) {
    parts.push(
      `Scene: ${ctx.scene_summary}. Mean luminance is ${ctx.lighting.mean_luminance}/255 (${ctx.lighting.exposure}, ${ctx.lighting.contrast}, ${ctx.lighting.temperature} tone).`
    );
    if (Math.abs(ctx.lighting.subject_vs_background_diff_pct) >= 12) {
      const rel = ctx.lighting.subject_vs_background_diff_pct < 0 ? 'darker' : 'brighter';
      parts.push(
        `The main subject is ${Math.abs(ctx.lighting.subject_vs_background_diff_pct)}% ${rel} than the background.`
      );
    }
    if (ctx.color_profile.dominant_colors.length > 0) {
      const cols = ctx.color_profile.dominant_colors.map((c) => `${c.name} (${c.sharePercent}%)`).join(', ');
      parts.push(`Dominant colors: ${cols}.`);
    }
  }

  if (ctx.uncertainties.length > 0) {
    parts.push(`Note: ${ctx.uncertainties[0]}`);
  }
  return parts.join(' ');
}
