import { Point, SelectionMode, SelectionState } from './types';

function computeBounds(mask: Uint8Array, width: number, height: number) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width: 0, height: 0, hasPixels: false };
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
    hasPixels: true,
  };
}

export function combineSelections(
  existing: SelectionState | null,
  incomingMask: Uint8Array,
  width: number,
  height: number,
  mode: SelectionMode,
  feather = 0
): SelectionState | null {
  const size = width * height;
  const out = new Uint8Array(size);

  if (!existing || !existing.active || mode === 'replace') {
    out.set(incomingMask);
  } else {
    const prev = existing.mask;
    for (let i = 0; i < size; i++) {
      if (mode === 'add') {
        out[i] = Math.max(prev[i], incomingMask[i]);
      } else if (mode === 'subtract') {
        out[i] = Math.max(0, prev[i] - incomingMask[i]);
      } else if (mode === 'intersect') {
        out[i] = Math.min(prev[i], incomingMask[i]);
      }
    }
  }

  if (feather > 0) {
    featherMaskInPlace(out, width, height, feather);
  }

  const bounds = computeBounds(out, width, height);
  if (!bounds.hasPixels) return null;

  return {
    active: true,
    mask: out,
    width,
    height,
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    feather,
  };
}

/** Adds a tapped or circled object to what is already selected. */
export function addToSelection(
  existing: SelectionState | null,
  objectMask: Uint8Array,
  width: number,
  height: number,
  feather = 0
): SelectionState | null {
  // Only the new object is feathered, so earlier ones do not blur further with each tap.
  const added = combineSelections(null, objectMask, width, height, 'replace', feather);
  if (!added) return existing;
  return combineSelections(existing, added.mask, width, height, 'add');
}

/**
 * Drops what was tapped at (x, y) and keeps the rest. A tapped object is taken out
 * by its own outline, so a neighbour it touches stays. Anything else selected
 * there, such as a painted patch, is dropped as one connected patch.
 */
export function deselectAt(
  sel: SelectionState,
  x: number,
  y: number,
  objects: Uint8Array[] = []
): { selection: SelectionState | null; objects: Uint8Array[] } {
  const { width, height } = sel;
  const start = Math.floor(y) * width + Math.floor(x);
  const mask = new Uint8Array(sel.mask);
  const hit = [...objects].reverse().find((o) => o.length === mask.length && o[start] >= 128);
  if (hit) {
    const others = objects.filter((o) => o !== hit && o.length === mask.length);
    for (let i = 0; i < mask.length; i++) {
      if (hit[i] > 0 && !others.some((o) => o[i] >= 128)) mask[i] = 0;
    }
    return { selection: combineSelections(null, mask, width, height, 'replace'), objects: others };
  }
  const stack: number[] = [];
  const clear = (i: number) => {
    if (mask[i] === 0) return;
    mask[i] = 0;
    stack.push(i);
  };
  clear(start);
  while (stack.length > 0) {
    const i = stack.pop()!;
    const col = i % width;
    if (col > 0) clear(i - 1);
    if (col < width - 1) clear(i + 1);
    if (i >= width) clear(i - width);
    if (i < width * (height - 1)) clear(i + width);
  }
  return { selection: combineSelections(null, mask, width, height, 'replace'), objects };
}

/** True where a tap lands on something already selected. */
export function isSelectedAt(sel: SelectionState | null, x: number, y: number): boolean {
  if (!sel?.active || x < 0 || y < 0 || x >= sel.width || y >= sel.height) return false;
  return sel.mask[Math.floor(y) * sel.width + Math.floor(x)] >= 128;
}

export function createRectMask(
  docW: number,
  docH: number,
  x: number,
  y: number,
  w: number,
  h: number
): Uint8Array {
  const mask = new Uint8Array(docW * docH);
  const x0 = Math.max(0, Math.floor(Math.min(x, x + w)));
  const y0 = Math.max(0, Math.floor(Math.min(y, y + h)));
  const x1 = Math.min(docW - 1, Math.floor(Math.max(x, x + w)));
  const y1 = Math.min(docH - 1, Math.floor(Math.max(y, y + h)));

  for (let py = y0; py <= y1; py++) {
    const row = py * docW;
    for (let px = x0; px <= x1; px++) {
      mask[row + px] = 255;
    }
  }
  return mask;
}

export function createEllipseMask(
  docW: number,
  docH: number,
  x: number,
  y: number,
  w: number,
  h: number
): Uint8Array {
  const mask = new Uint8Array(docW * docH);
  const rx = Math.abs(w) / 2;
  const ry = Math.abs(h) / 2;
  if (rx < 0.5 || ry < 0.5) return mask;

  const cx = Math.min(x, x + w) + rx;
  const cy = Math.min(y, y + h) + ry;

  const x0 = Math.max(0, Math.floor(cx - rx));
  const y0 = Math.max(0, Math.floor(cy - ry));
  const x1 = Math.min(docW - 1, Math.ceil(cx + rx));
  const y1 = Math.min(docH - 1, Math.ceil(cy + ry));

  for (let py = y0; py <= y1; py++) {
    const dy = (py + 0.5 - cy) / ry;
    const row = py * docW;
    for (let px = x0; px <= x1; px++) {
      const dx = (px + 0.5 - cx) / rx;
      if (dx * dx + dy * dy <= 1) {
        mask[row + px] = 255;
      }
    }
  }
  return mask;
}

export function createPolygonMask(docW: number, docH: number, points: Point[]): Uint8Array {
  const mask = new Uint8Array(docW * docH);
  if (points.length < 3) return mask;

  let minX = docW;
  let minY = docH;
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(docW - 1, Math.ceil(maxX));
  const y1 = Math.min(docH - 1, Math.ceil(maxY));

  for (let py = y0; py <= y1; py++) {
    const row = py * docW;
    for (let px = x0; px <= x1; px++) {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const xi = points[i].x;
        const yi = points[i].y;
        const xj = points[j].x;
        const yj = points[j].y;

        const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
        if (intersect) inside = !inside;
      }
      if (inside) mask[row + px] = 255;
    }
  }
  return mask;
}

export function createMagicWandMask(
  imageData: ImageData,
  startX: number,
  startY: number,
  tolerance: number,
  contiguous: boolean
): Uint8Array {
  const { width, height, data } = imageData;
  const mask = new Uint8Array(width * height);
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return mask;

  const startIdx = (sy * width + sx) * 4;
  const sr = data[startIdx];
  const sg = data[startIdx + 1];
  const sb = data[startIdx + 2];
  const sa = data[startIdx + 3];
  const maxDistSq = tolerance * tolerance * 3;

  const matches = (pixelIdx: number) => {
    const i = pixelIdx * 4;
    const dr = data[i] - sr;
    const dg = data[i + 1] - sg;
    const db = data[i + 2] - sb;
    const da = data[i + 3] - sa;
    return dr * dr + dg * dg + db * db + da * da <= maxDistSq;
  };

  if (!contiguous) {
    for (let p = 0; p < width * height; p++) {
      if (matches(p)) mask[p] = 255;
    }
    return mask;
  }

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const startPixel = sy * width + sx;
  queue[tail++] = startPixel;
  visited[startPixel] = 1;

  while (head < tail) {
    const p = queue[head++];
    if (!matches(p)) continue;
    mask[p] = 255;

    const px = p % width;
    const py = (p - px) / width;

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

  return mask;
}

export function selectAllMask(width: number, height: number): SelectionState {
  const mask = new Uint8Array(width * height);
  mask.fill(255);
  return {
    active: true,
    mask,
    width,
    height,
    bounds: { x: 0, y: 0, width, height },
    feather: 0,
  };
}

export function invertSelection(sel: SelectionState): SelectionState | null {
  const next = new Uint8Array(sel.mask.length);
  for (let i = 0; i < sel.mask.length; i++) {
    next[i] = 255 - sel.mask[i];
  }
  const bounds = computeBounds(next, sel.width, sel.height);
  if (!bounds.hasPixels) return null;
  return {
    active: true,
    mask: next,
    width: sel.width,
    height: sel.height,
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    feather: sel.feather,
  };
}

/**
 * Paints a circular dab (add or subtract) directly onto a selection mask
 * respecting brush size, hardness, and opacity, and returns an updated SelectionState.
 */
export function paintSelectionDab(
  existing: SelectionState | null,
  width: number,
  height: number,
  x: number,
  y: number,
  brushSize: number,
  hardness: number,
  opacity: number,
  mode: 'add' | 'subtract'
): SelectionState | null {
  const mask = existing?.mask && existing.mask.length === width * height
    ? new Uint8Array(existing.mask)
    : new Uint8Array(width * height);

  const r = Math.max(1, brushSize / 2);
  const hard = Math.max(0, Math.min(1, hardness / 100));
  const op = Math.max(0.05, Math.min(1, opacity / 100));
  const x0 = Math.max(0, Math.floor(x - r - 1));
  const y0 = Math.max(0, Math.floor(y - r - 1));
  const x1 = Math.min(width - 1, Math.ceil(x + r + 1));
  const y1 = Math.min(height - 1, Math.ceil(y + r + 1));

  for (let py = y0; py <= y1; py++) {
    const dy = py + 0.5 - y;
    const row = py * width;
    for (let px = x0; px <= x1; px++) {
      const dx = px + 0.5 - x;
      const dist = Math.hypot(dx, dy);
      if (dist > r) continue;
      let falloff = 1;
      if (hard < 0.99 && dist > r * hard) {
        falloff = Math.max(0, 1 - (dist - r * hard) / Math.max(0.001, r * (1 - hard)));
      }
      const strength = falloff * op * 255;
      const idx = row + px;
      if (mode === 'add') {
        mask[idx] = Math.min(255, Math.max(mask[idx], Math.round(strength)));
      } else {
        mask[idx] = Math.max(0, Math.round(mask[idx] - strength));
      }
    }
  }

  const bounds = computeBounds(mask, width, height);
  if (!bounds.hasPixels) return null;
  return {
    active: true,
    mask,
    width,
    height,
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    feather: existing?.feather ?? 0,
  };
}

export function featherMaskInPlace(mask: Uint8Array, width: number, height: number, radius: number): void {
  const r = Math.max(1, Math.round(radius));
  const temp = new Uint8Array(mask.length);

  // Horizontal box blur pass
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    const win = 2 * r + 1;
    for (let kx = -r; kx <= r; kx++) {
      const sx = Math.max(0, Math.min(width - 1, kx));
      sum += mask[row + sx];
    }
    for (let x = 0; x < width; x++) {
      temp[row + x] = Math.round(sum / win);
      const removeX = Math.max(0, x - r);
      const addX = Math.min(width - 1, x + r + 1);
      sum += mask[row + addX] - mask[row + removeX];
    }
  }

  // Vertical box blur pass
  for (let x = 0; x < width; x++) {
    let sum = 0;
    const win = 2 * r + 1;
    for (let ky = -r; ky <= r; ky++) {
      const sy = Math.max(0, Math.min(height - 1, ky));
      sum += temp[sy * width + x];
    }
    for (let y = 0; y < height; y++) {
      mask[y * width + x] = Math.round(sum / win);
      const removeY = Math.max(0, y - r);
      const addY = Math.min(height - 1, y + r + 1);
      sum += temp[addY * width + x] - temp[removeY * width + x];
    }
  }
}

/**
 * Draws marching-ants boundary pixels for the current selection mask onto an overlay canvas.
 */
export function renderSelectionOverlay(
  ctx: CanvasRenderingContext2D,
  sel: SelectionState,
  dashOffset: number,
  /** `tint` fills the area; `edge` is the outline width in image pixels. */
  { tint = false, edge = 1 }: { tint?: boolean; edge?: number } = {}
): void {
  const { width, height, mask } = sel;
  const img = ctx.createImageData(width, height);
  const out = img.data;
  const dash = 4 * edge;
  const phase = Math.floor(dashOffset) % (2 * dash);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      const p = idx * 4;
      const inside = mask[idx] >= 128;

      const isEdge =
        inside &&
        (x < edge ||
          x >= width - edge ||
          y < edge ||
          y >= height - edge ||
          mask[idx - edge] < 128 ||
          mask[idx + edge] < 128 ||
          mask[idx - edge * width] < 128 ||
          mask[idx + edge * width] < 128);

      if (isEdge) {
        const light = (x + y + phase) % (2 * dash) < dash;
        out[p] = light ? 255 : 15;
        out[p + 1] = light ? 255 : 23;
        out[p + 2] = light ? 255 : 42;
        out[p + 3] = 240;
      } else if (tint && mask[idx] > 5) {
        out[p] = 59;
        out[p + 1] = 130;
        out[p + 2] = 246;
        out[p + 3] = Math.round((mask[idx] / 255) * 135);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
}
