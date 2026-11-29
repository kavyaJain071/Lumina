import { applyBasicAdjustmentsToImageData, hasActiveAdjustments } from './adjustments';
import { getEffectiveMaskAlpha } from './masking';
import { applyConversationalEditToImageData } from './parametricEffects';
import { BlendMode, DocumentTab, Layer } from './types';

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

export function getLayerStateSignature(doc: DocumentTab, layerId: string): string {
  const ops = (doc.aiOperations ?? []).filter(
    (op) => op.enabled && !op.conversational?.isPreview && op.targetLayerId === layerId
  );
  return `${layerId}:${ops.map((o) => `${o.id}@${o.activeVariantIndex}`).join(',')}`;
}

/**
 * Returns a working canvas for `layer` with all committed, enabled AI operations
 * (such as Smart Remove inpainting patches and prior conversational edits) applied.
 */
export function getWorkingLayerCanvas(doc: DocumentTab, layer: Layer): HTMLCanvasElement {
  const w = doc.width;
  const h = doc.height;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  if (!layer.canvas) return out;

  ctx.drawImage(layer.canvas, layer.x, layer.y);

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
    const variant = op.variants[op.activeVariantIndex];
    if (variant) {
      ctx.drawImage(variant.patchCanvas, op.region.x, op.region.y);
    }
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
  options: { skipAdjustments?: boolean } = {}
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

    if (!layer.canvas) continue;

    sctx.clearRect(0, 0, width, height);
    sctx.drawImage(layer.canvas, layer.x, layer.y);

    // Non-destructive AI Edit Operations (Smart Remove & Conversational Relighting/Adjustments)
    if (!options.skipAdjustments && doc.aiOperations?.length) {
      for (const op of doc.aiOperations) {
        if (!op.enabled || op.targetLayerId !== layer.id) continue;
        if (op.conversational) {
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
          continue;
        }
        const variant = op.variants[op.activeVariantIndex];
        if (!variant) continue;
        sctx.drawImage(variant.patchCanvas, op.region.x, op.region.y);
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
