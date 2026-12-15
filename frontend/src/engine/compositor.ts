import { applyBasicAdjustmentsToImageData, hasActiveAdjustments } from './adjustments';
import { getEffectiveMaskAlpha } from './masking';
import { applyConversationalEditToImageData } from './parametricEffects';
import { AiEditOperation, BlendMode, DocumentTab, Layer } from './types';

function blendModeToCompositeOp(mode: BlendMode): GlobalCompositeOperation {
  switch (mode) {
    case 'normal':
      return 'source-over';
    case 'linear-dodge':
      return 'lighter';
    case 'linear-burn':
      return 'multiply';
    default:
      return mode as GlobalCompositeOperation;
  }
}

function drawOperationPatch(ctx: CanvasRenderingContext2D, op: AiEditOperation): void {
  const variant = op.variants[op.activeVariantIndex];
  if (!variant || op.opacity === 0) return;
  ctx.save();
  ctx.globalAlpha = op.opacity ?? 1;
  if (op.kind === 'restyle' && !op.isGenerative) {
    // Recolor the layer without changing the alpha of its existing pixels.
    ctx.globalCompositeOperation = 'source-atop';
  }
  ctx.drawImage(variant.patchCanvas, op.region.x, op.region.y);
  ctx.restore();
}

const canvasIds = new WeakMap<HTMLCanvasElement, number>();
let nextCanvasId = 1;

function getCanvasId(canvas: HTMLCanvasElement | undefined): number {
  if (!canvas) return 0;
  let id = canvasIds.get(canvas);
  if (!id) {
    id = nextCanvasId++;
    canvasIds.set(canvas, id);
  }
  return id;
}

/** Keys AI mask and analysis caches, so it must change whenever the layer's pixels move. */
export function getLayerStateSignature(doc: DocumentTab, layerId: string): string {
  const ops = (doc.aiOperations ?? []).filter(
    (op) => op.enabled && !op.conversational?.isPreview && op.targetLayerId === layerId
  );
  const layer = doc.layers.find((l) => l.id === layerId);
  const geometry = layer
    ? [getCanvasId(layer.canvas), layer.x, layer.y, layer.width, layer.height, layer.rotation ?? 0, +!!layer.flipX, +!!layer.flipY].join(',')
    : '';
  return `${layerId}:${doc.width}x${doc.height}:${geometry}:${ops.map((o) => `${o.id}@${o.activeVariantIndex}`).join(',')}`;
}

/**
 * Returns a working canvas for `layer` with all committed, enabled AI operations
 * (such as Smart Remove inpainting patches and prior conversational edits) applied.
 */
function drawTransformedRaster(ctx: CanvasRenderingContext2D, layer: Layer): void {
  if (!layer.canvas) return;
  const w = layer.width || layer.canvas.width;
  const h = layer.height || layer.canvas.height;
  const rot = ((layer.rotation ?? 0) * Math.PI) / 180;
  const sx = layer.flipX ? -1 : 1;
  const sy = layer.flipY ? -1 : 1;

  if (rot === 0 && sx === 1 && sy === 1 && w === layer.canvas.width && h === layer.canvas.height) {
    ctx.drawImage(layer.canvas, layer.x, layer.y);
    return;
  }

  ctx.save();
  ctx.translate(layer.x + w / 2, layer.y + h / 2);
  if (rot !== 0) ctx.rotate(rot);
  if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
  ctx.drawImage(layer.canvas, -w / 2, -h / 2, w, h);
  ctx.restore();
}

function drawTextLayer(ctx: CanvasRenderingContext2D, layer: Layer): void {
  const t = layer.text;
  if (!t) return;
  const w = Math.max(20, layer.width || 240);
  const h = Math.max(20, layer.height || 60);
  const rot = ((layer.rotation ?? 0) * Math.PI) / 180;
  const sx = layer.flipX ? -1 : 1;
  const sy = layer.flipY ? -1 : 1;

  ctx.save();
  ctx.translate(layer.x + w / 2, layer.y + h / 2);
  if (rot !== 0) ctx.rotate(rot);
  if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
  ctx.translate(-w / 2, -h / 2);

  if (t.backgroundColor && t.backgroundColor !== 'transparent') {
    ctx.fillStyle = t.backgroundColor;
    ctx.fillRect(0, 0, w, h);
  }

  const stylePrefix = `${t.fontStyle === 'italic' ? 'italic ' : ''}${t.fontWeight === 'bold' ? 'bold ' : ''}`;
  ctx.font = `${stylePrefix}${t.fontSize}px ${t.fontFamily}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = t.align;
  if (t.shadowBlur && t.shadowBlur > 0) {
    ctx.shadowBlur = t.shadowBlur;
    ctx.shadowColor = t.shadowColor || 'rgba(0,0,0,0.65)';
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2;
  }

  const lines = (t.content || '').split('\n');
  const lineH = Math.max(12, t.fontSize * (t.lineHeight || 1.2));
  const xAnchor = t.align === 'center' ? w / 2 : t.align === 'right' ? w - 4 : 4;

  lines.forEach((line, idx) => {
    const py = 4 + idx * lineH;
    if (t.letterSpacing && Math.abs(t.letterSpacing) > 0.1) {
      let curX = xAnchor;
      if (t.align !== 'left') {
        const totalW =
          ctx.measureText(line).width + Math.max(0, line.length - 1) * t.letterSpacing;
        curX = t.align === 'center' ? (w - totalW) / 2 : w - 4 - totalW;
      }
      ctx.textAlign = 'left';
      for (const ch of line) {
        if (t.strokeWidth && t.strokeWidth > 0) {
          ctx.lineWidth = t.strokeWidth;
          ctx.strokeStyle = t.strokeColor || '#000000';
          ctx.strokeText(ch, curX, py);
        }
        ctx.fillStyle = t.color;
        ctx.fillText(ch, curX, py);
        curX += ctx.measureText(ch).width + t.letterSpacing;
      }
      ctx.textAlign = t.align;
    } else {
      if (t.strokeWidth && t.strokeWidth > 0) {
        ctx.lineWidth = t.strokeWidth;
        ctx.strokeStyle = t.strokeColor || '#000000';
        ctx.strokeText(line, xAnchor, py);
      }
      ctx.fillStyle = t.color;
      ctx.fillText(line, xAnchor, py);
    }

    if (t.underline && line.length > 0) {
      const mW = ctx.measureText(line).width + Math.max(0, line.length - 1) * (t.letterSpacing || 0);
      const ux = t.align === 'center' ? w / 2 - mW / 2 : t.align === 'right' ? w - 4 - mW : 4;
      ctx.fillStyle = t.color;
      ctx.fillRect(ux, py + t.fontSize + 1, mW, Math.max(1, Math.round(t.fontSize / 16)));
    }
  });

  ctx.restore();
}

export function getWorkingLayerCanvas(doc: DocumentTab, layer: Layer): HTMLCanvasElement {
  const w = doc.width;
  const h = doc.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  if (!layer.canvas) return out;

  drawTransformedRaster(ctx, layer);

  for (const op of doc.aiOperations ?? []) {
    if (!op.enabled || op.conversational?.isPreview || op.targetLayerId !== layer.id) continue;
    if (op.conversational) {
      const subs = op.conversational.subOperations;
      if (subs && subs.length > 0) {
        const img = ctx.getImageData(0, 0, w, h);
        for (const sub of subs) {
          if (!sub.enabled) continue;
          const maskAlpha = sub.maskData.length === w * h ? sub.maskData : null;
          applyConversationalEditToImageData(
            img,
            sub.adjustments,
            sub.lighting,
            sub.effects,
            maskAlpha,
            sub.intensityScale * op.conversational.intensityScale
          );
        }
        ctx.putImageData(img, 0, 0);
      } else {
        const img = ctx.getImageData(0, 0, w, h);
        const maskAlpha = op.maskData.length === w * h ? op.maskData : null;
        applyConversationalEditToImageData(
          img,
          op.conversational.adjustments,
          op.conversational.lighting,
          op.conversational.effects,
          maskAlpha,
          op.conversational.intensityScale
        );
        ctx.putImageData(img, 0, 0);
      }
      continue;
    }
    drawOperationPatch(ctx, op);
  }
  return out;
}

export function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0);
  return c;
}

export function generateLayerThumbnail(layer: Layer): string {
  const thumb = document.createElement('canvas');
  thumb.width = 48;
  thumb.height = 48;
  const ctx = thumb.getContext('2d')!;

  if (layer.type === 'adjustment') {
    const grad = ctx.createLinearGradient(0, 0, 48, 48);
    grad.addColorStop(0, '#3b82f6');
    grad.addColorStop(1, '#1d4ed8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 48, 48);
    return thumb.toDataURL();
  }

  if (layer.type === 'group') {
    ctx.fillStyle = '#3f3f46';
    ctx.fillRect(4, 10, 40, 28);
    return thumb.toDataURL();
  }

  if (layer.type === 'text') {
    ctx.fillStyle = '#18181b';
    ctx.fillRect(0, 0, 48, 48);
    ctx.fillStyle = layer.text?.color || '#ffffff';
    ctx.font = 'bold 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', 24, 25);
    return thumb.toDataURL();
  }

  if (layer.canvas) {
    const scale = Math.min(48 / layer.canvas.width, 48 / layer.canvas.height);
    const w = layer.canvas.width * scale;
    const h = layer.canvas.height * scale;
    ctx.drawImage(layer.canvas, (48 - w) / 2, (48 - h) / 2, w, h);
  }

  return thumb.toDataURL();
}

/**
 * Composites all visible layers of a document onto `targetCtx` non-destructively.
 * Layers array is ordered top-to-bottom (index 0 = top layer), so we render bottom-to-top.
 */
export function compositeDocument(
  doc: DocumentTab,
  targetCtx: CanvasRenderingContext2D,
  options: {
    skipAdjustments?: boolean;
    relightMeasurement?: { operationId: string; onMeasured: (op: AiEditOperation, processingTimeMs: number) => void };
  } = {}
): void {
  const { width, height, layers } = doc;
  targetCtx.clearRect(0, 0, width, height);

  const scratch = document.createElement('canvas');
  scratch.width = width;
  scratch.height = height;
  const sctx = scratch.getContext('2d')!;

  const groupVisible = (layer: Layer): boolean => {
    if (!layer.visible) return false;
    if (layer.parentId) {
      const parent = layers.find((l) => l.id === layer.parentId);
      if (parent && !groupVisible(parent)) return false;
    }
    return true;
  };

  // Render bottom-to-top
  for (let i = layers.length - 1; i >= 0; i--) {
    const layer = layers[i];
    if (!groupVisible(layer)) continue;
    if (layer.type === 'group') continue;

    if (layer.type === 'adjustment') {
      if (options.skipAdjustments) continue;
      if (!hasActiveAdjustments(layer.adjustments)) continue;

      const currentImg = targetCtx.getImageData(0, 0, width, height);
      const maskAlpha =
        layer.mask && layer.mask.enabled ? getEffectiveMaskAlpha(layer.mask, width, height) : null;
      applyBasicAdjustmentsToImageData(currentImg, layer.adjustments, maskAlpha);

      if (layer.opacity < 100) {
        const origImg = targetCtx.getImageData(0, 0, width, height);
        const alpha = layer.opacity / 100;
        for (let p = 0; p < currentImg.data.length; p += 4) {
          currentImg.data[p] = Math.round(origImg.data[p] + (currentImg.data[p] - origImg.data[p]) * alpha);
          currentImg.data[p + 1] = Math.round(
            origImg.data[p + 1] + (currentImg.data[p + 1] - origImg.data[p + 1]) * alpha
          );
          currentImg.data[p + 2] = Math.round(
            origImg.data[p + 2] + (currentImg.data[p + 2] - origImg.data[p + 2]) * alpha
          );
        }
      }
      targetCtx.putImageData(currentImg, 0, 0);
      continue;
    }

    if (layer.type === 'text') {
      sctx.clearRect(0, 0, width, height);
      drawTextLayer(sctx, layer);
    } else {
      if (!layer.canvas) continue;
      sctx.clearRect(0, 0, width, height);
      drawTransformedRaster(sctx, layer);
    }

    // Non-destructive AI Edit Operations (Smart Remove & Conversational Relighting/Adjustments)
    if (!options.skipAdjustments && doc.aiOperations?.length) {
      for (const op of doc.aiOperations) {
        if (!op.enabled || op.targetLayerId !== layer.id) continue;
        if (op.conversational) {
          const onMeasured = options.relightMeasurement?.operationId === op.id
            ? options.relightMeasurement.onMeasured : undefined;
          const startedAt = onMeasured ? performance.now() : 0;
          const subs = op.conversational.subOperations;
          if (subs && subs.length > 0) {
            const img = sctx.getImageData(0, 0, width, height);
            for (const sub of subs) {
              if (!sub.enabled) continue;
              const maskAlpha = sub.maskData.length === width * height ? sub.maskData : null;
              applyConversationalEditToImageData(
                img,
                sub.adjustments,
                sub.lighting,
                sub.effects,
                maskAlpha,
                sub.intensityScale * op.conversational.intensityScale
              );
            }
            sctx.putImageData(img, 0, 0);
          } else {
            const img = sctx.getImageData(0, 0, width, height);
            const maskAlpha = op.maskData.length === width * height ? op.maskData : null;
            applyConversationalEditToImageData(
              img,
              op.conversational.adjustments,
              op.conversational.lighting,
              op.conversational.effects,
              maskAlpha,
              op.conversational.intensityScale
            );
            sctx.putImageData(img, 0, 0);
          }
          onMeasured?.(op, performance.now() - startedAt);
          continue;
        }
        drawOperationPatch(sctx, op);
      }
    }

    // Non-destructive per-layer adjustments
    if (!options.skipAdjustments && hasActiveAdjustments(layer.adjustments)) {
      const img = sctx.getImageData(0, 0, width, height);
      applyBasicAdjustmentsToImageData(img, layer.adjustments);
      sctx.putImageData(img, 0, 0);
    }

    // Apply layer mask if present & enabled
    if (layer.mask && layer.mask.enabled) {
      const maskAlpha = getEffectiveMaskAlpha(layer.mask, width, height);
      const img = sctx.getImageData(0, 0, width, height);
      const d = img.data;
      for (let p = 0, px = 0; p < d.length; p += 4, px++) {
        d[p + 3] = Math.round((d[p + 3] * maskAlpha[px]) / 255);
      }
      sctx.putImageData(img, 0, 0);
    }

    targetCtx.save();
    targetCtx.globalAlpha = Math.max(0, Math.min(1, (layer.opacity / 100) * (layer.fill / 100)));
    targetCtx.globalCompositeOperation = blendModeToCompositeOp(layer.blendMode);
    targetCtx.drawImage(scratch, 0, 0);
    targetCtx.restore();
  }
}
