import { BrushSettings, LayerMask, SelectionState } from './types';

export function createLayerMask(
  width: number,
  height: number,
  mode: 'reveal' | 'hide' | 'selection',
  selection?: SelectionState | null
): LayerMask {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  if (mode === 'reveal') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } else if (mode === 'hide') {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
  } else if (mode === 'selection' && selection?.active) {
    const img = ctx.createImageData(width, height);
    for (let i = 0; i < selection.mask.length; i++) {
      const v = selection.mask[i];
      const p = i * 4;
      img.data[p] = v;
      img.data[p + 1] = v;
      img.data[p + 2] = v;
      img.data[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } else {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }

  return {
    enabled: true,
    inverted: false,
    showOverlay: false,
    density: 100,
    feather: 0,
    canvas,
  };
}

export function invertMaskCanvas(mask: LayerMask): void {
  const ctx = mask.canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, mask.canvas.width, mask.canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = 255 - d[i];
    d[i + 1] = 255 - d[i + 1];
    d[i + 2] = 255 - d[i + 2];
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Paints a soft/hard brush dab onto a canvas (raster layer or grayscale mask).
 * Respects active selection if provided.
 */
export function paintBrushDab(
  targetCanvas: HTMLCanvasElement,
  x: number,
  y: number,
  brush: BrushSettings,
  options: { erase?: boolean; selection?: SelectionState | null } = {}
): void {
  const ctx = targetCanvas.getContext('2d')!;
  const r = Math.max(1, brush.size / 2);
  const hardness = Math.max(0, Math.min(1, brush.hardness / 100));
  const alpha = Math.max(0.01, Math.min(1, (brush.opacity / 100) * (brush.flow / 100)));

  ctx.save();
  if (options.erase) {
    ctx.globalCompositeOperation = 'destination-out';
  }

  if (options.selection?.active) {
    // Clip dab using a temporary canvas masked by selection
    const temp = document.createElement('canvas');
    temp.width = Math.ceil(r * 2 + 4);
    temp.height = Math.ceil(r * 2 + 4);
    const tctx = temp.getContext('2d')!;
    const ox = Math.floor(x - r - 2);
    const oy = Math.floor(y - r - 2);

    const grad = tctx.createRadialGradient(x - ox, y - oy, r * hardness, x - ox, y - oy, r);
    grad.addColorStop(0, brush.color);
    grad.addColorStop(1, 'rgba(0,0,0,0)');

    tctx.globalAlpha = alpha;
    tctx.fillStyle = options.erase ? '#000000' : grad;
    if (options.erase) {
      const eGrad = tctx.createRadialGradient(x - ox, y - oy, r * hardness, x - ox, y - oy, r);
      eGrad.addColorStop(0, 'rgba(0,0,0,1)');
      eGrad.addColorStop(1, 'rgba(0,0,0,0)');
      tctx.fillStyle = eGrad;
    }
    tctx.beginPath();
    tctx.arc(x - ox, y - oy, r, 0, Math.PI * 2);
    tctx.fill();

    const img = tctx.getImageData(0, 0, temp.width, temp.height);
    const sel = options.selection;
    for (let py = 0; py < temp.height; py++) {
      const docY = oy + py;
      if (docY < 0 || docY >= sel.height) continue;
      for (let px = 0; px < temp.width; px++) {
        const docX = ox + px;
        if (docX < 0 || docX >= sel.width) continue;
        const sVal = sel.mask[docY * sel.width + docX] / 255;
        const idx = (py * temp.width + px) * 4 + 3;
        img.data[idx] = Math.round(img.data[idx] * sVal);
      }
    }
    tctx.putImageData(img, 0, 0);
    ctx.drawImage(temp, ox, oy);
    ctx.restore();
    return;
  }

  ctx.globalAlpha = alpha;
  if (hardness >= 0.99) {
    ctx.fillStyle = options.erase ? '#000000' : brush.color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  } else {
    const grad = ctx.createRadialGradient(x, y, r * hardness, x, y, r);
    if (options.erase) {
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
    } else {
      grad.addColorStop(0, brush.color);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export function getEffectiveMaskAlpha(mask: LayerMask, docW: number, docH: number): Uint8Array {
  const ctx = mask.canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, docW, docH);
  const d = img.data;
  const out = new Uint8Array(docW * docH);
  const density = mask.density / 100;

  for (let i = 0, px = 0; i < d.length; i += 4, px++) {
    let val = d[i]; // R channel represents grayscale mask value
    if (mask.inverted) val = 255 - val;
    // Density blends between full reveal (255) and masked value
    out[px] = Math.round(255 * (1 - density) + val * density);
  }
  return out;
}
