import { generateLayerThumbnail } from './compositor';
import { createMaskPreviewDataUrl } from './smartRemove';
import { BlendMode, DEFAULT_ADJUSTMENTS, DocumentTab, Layer, TextLayerData } from './types';

export const DEFAULT_TEXT_DATA: TextLayerData = {
  content: 'Double-click to edit',
  fontFamily: 'Inter, system-ui, sans-serif',
  fontSize: 42,
  fontWeight: 'bold',
  fontStyle: 'normal',
  underline: false,
  align: 'left',
  color: '#ffffff',
  lineHeight: 1.2,
  letterSpacing: 0,
  strokeColor: '#000000',
  strokeWidth: 0,
  shadowBlur: 0,
  shadowColor: 'rgba(0,0,0,0.65)',
  backgroundColor: 'transparent',
};

export type EditorActionName =
  | 'add_image_layer'
  | 'create_text_layer'
  | 'update_text_layer'
  | 'select_layer'
  | 'rename_layer'
  | 'duplicate_layer'
  | 'delete_layer'
  | 'set_layer_visibility'
  | 'set_layer_lock'
  | 'set_layer_opacity'
  | 'set_layer_blend_mode'
  | 'reorder_layer'
  | 'transform_layer'
  | 'rotate_layer'
  | 'flip_layer'
  | 'align_layer'
  | 'reset_layer_transform'
  | 'crop_document'
  | 'resize_document'
  | 'rotate_document'
  | 'flip_document';

export const EDITOR_CAPABILITY_REGISTRY: Record<EditorActionName, string> = {
  add_image_layer: 'Import an image as an independent layer above the current document',
  create_text_layer: 'Create an editable text layer with font, size, color, style, and position',
  update_text_layer: 'Modify content, typography, color, or spacing of an existing text layer',
  select_layer: 'Select a layer by ID, name, or type (e.g. text, logo, background)',
  rename_layer: 'Rename a layer',
  duplicate_layer: 'Duplicate a layer',
  delete_layer: 'Delete a non-sole layer',
  set_layer_visibility: 'Show or hide a layer',
  set_layer_lock: 'Lock or unlock a layer',
  set_layer_opacity: 'Set layer opacity (0-100)',
  set_layer_blend_mode: 'Set layer blend mode',
  reorder_layer: 'Move a layer up, down, to top, or to bottom',
  transform_layer: 'Move, resize, or scale a layer (preserving aspect ratio by default)',
  rotate_layer: 'Rotate a layer by degrees (relative or absolute)',
  flip_layer: 'Flip a layer horizontally or vertically',
  align_layer: 'Align a layer horizontally/vertically relative to the document canvas',
  reset_layer_transform: 'Reset layer rotation, flip, and scale back to original dimensions',
  crop_document: 'Crop the document canvas to a rectangle or aspect ratio',
  resize_document: 'Resize document dimensions (width x height)',
  rotate_document: 'Rotate the entire document 90° CW, 90° CCW, or 180°',
  flip_document: 'Flip the entire document horizontally or vertically',
};

export function resolveLayerTarget(doc: DocumentTab, target?: string): Layer | undefined {
  if (!target || target === 'active' || target === 'selected' || target === 'current') {
    return doc.layers.find((l) => l.id === doc.activeLayerId) ?? doc.layers[0];
  }
  const t = target.toLowerCase().trim();
  const byId = doc.layers.find((l) => l.id === target);
  if (byId) return byId;
  if (t === 'text' || t === 'text_layer') {
    return doc.layers.find((l) => l.type === 'text');
  }
  if (t === 'background') {
    return doc.layers.find((l) => l.name.toLowerCase().includes('background')) ?? doc.layers[doc.layers.length - 1];
  }
  if (t === 'top' || t === 'newest') {
    return doc.layers[0];
  }
  const byName = doc.layers.find((l) => l.name.toLowerCase().includes(t));
  return byName ?? doc.layers.find((l) => l.id === doc.activeLayerId);
}

export function createTextLayerInDoc(
  doc: DocumentTab,
  opts: Partial<TextLayerData> & {
    name?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rotation?: number;
  } = {}
): { doc: DocumentTab; layer: Layer } {
  const textData: TextLayerData = {
    ...DEFAULT_TEXT_DATA,
    ...opts,
    content: opts.content ?? DEFAULT_TEXT_DATA.content,
  };
  const lines = textData.content.split('\n');
  const maxChars = Math.max(4, ...lines.map((l) => l.length));
  const width = Math.max(80, Math.round(opts.width ?? Math.min(doc.width - 24, maxChars * textData.fontSize * 0.65 + 24)));
  const height = Math.max(40, Math.round(opts.height ?? lines.length * textData.fontSize * textData.lineHeight + 16));
  const x = opts.x !== undefined ? Math.round(opts.x) : Math.round((doc.width - width) / 2);
  const y = opts.y !== undefined ? Math.round(opts.y) : Math.round((doc.height - height) / 2);

  const layer: Layer = {
    id: crypto.randomUUID(),
    name: opts.name || `Text: ${textData.content.slice(0, 18)}`,
    type: 'text',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x,
    y,
    width,
    height,
    rotation: opts.rotation ?? 0,
    scaleX: 1,
    scaleY: 1,
    text: textData,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
  };
  layer.thumbnailUrl = generateLayerThumbnail(layer);

  return {
    layer,
    doc: {
      ...doc,
      layers: [layer, ...doc.layers],
      activeLayerId: layer.id,
    },
  };
}

export function updateTextLayerInDoc(
  doc: DocumentTab,
  layerId: string,
  patch: Partial<TextLayerData>
): DocumentTab {
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'text' || !l.text) return l;
      const nextText = { ...l.text, ...patch };
      const updated: Layer = {
        ...l,
        text: nextText,
        name: patch.content ? `Text: ${patch.content.slice(0, 18)}` : l.name,
      };
      updated.thumbnailUrl = generateLayerThumbnail(updated);
      return updated;
    }),
  };
}

export function transformLayerInDoc(
  doc: DocumentTab,
  layerId: string,
  params: {
    x?: number;
    y?: number;
    dx?: number;
    dy?: number;
    width?: number;
    height?: number;
    scale?: number;
    scaleX?: number;
    scaleY?: number;
    rotation?: number;
    deltaRotation?: number;
    flipX?: boolean;
    flipY?: boolean;
    maintainAspectRatio?: boolean;
  }
): DocumentTab {
  const keepRatio = params.maintainAspectRatio !== false;
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== layerId || l.locked) return l;
      const baseW = Math.max(1, l.width || l.canvas?.width || 100);
      const baseH = Math.max(1, l.height || l.canvas?.height || 100);
      const ratio = baseW / baseH;

      let nextW = baseW;
      let nextH = baseH;
      if (typeof params.scale === 'number' && params.scale > 0) {
        nextW = Math.max(8, Math.round(baseW * params.scale));
        nextH = Math.max(8, Math.round(baseH * params.scale));
      } else if (typeof params.scaleX === 'number' || typeof params.scaleY === 'number') {
        const sx = typeof params.scaleX === 'number' ? Math.max(0.05, params.scaleX) : 1;
        const sy = typeof params.scaleY === 'number' ? Math.max(0.05, params.scaleY) : keepRatio ? sx : 1;
        nextW = Math.max(8, Math.round(baseW * sx));
        nextH = Math.max(8, Math.round(baseH * sy));
      } else if (typeof params.width === 'number' && typeof params.height === 'number' && !keepRatio) {
        nextW = Math.max(8, Math.round(params.width));
        nextH = Math.max(8, Math.round(params.height));
      } else if (typeof params.width === 'number') {
        nextW = Math.max(8, Math.round(params.width));
        nextH = keepRatio ? Math.max(8, Math.round(nextW / ratio)) : baseH;
      } else if (typeof params.height === 'number') {
        nextH = Math.max(8, Math.round(params.height));
        nextW = keepRatio ? Math.max(8, Math.round(nextH * ratio)) : baseW;
      }

      const nextX =
        typeof params.x === 'number'
          ? Math.round(params.x)
          : Math.round(l.x + (params.dx ?? 0));
      const nextY =
        typeof params.y === 'number'
          ? Math.round(params.y)
          : Math.round(l.y + (params.dy ?? 0));
      const nextRot =
        typeof params.rotation === 'number'
          ? ((params.rotation % 360) + 360) % 360
          : (((l.rotation ?? 0) + (params.deltaRotation ?? 0)) % 360 + 360) % 360;

      const origW = l.canvas?.width || baseW;
      const origH = l.canvas?.height || baseH;

      return {
        ...l,
        x: nextX,
        y: nextY,
        width: nextW,
        height: nextH,
        rotation: nextRot,
        scaleX: Number((nextW / origW).toFixed(3)),
        scaleY: Number((nextH / origH).toFixed(3)),
        flipX: params.flipX !== undefined ? params.flipX : l.flipX,
        flipY: params.flipY !== undefined ? params.flipY : l.flipY,
      };
    }),
  };
}

export function alignLayerInDoc(
  doc: DocumentTab,
  layerId: string,
  align: {
    horizontal?: 'left' | 'center' | 'right';
    vertical?: 'top' | 'center' | 'bottom';
  }
): DocumentTab {
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== layerId || l.locked) return l;
      let nx = l.x;
      let ny = l.y;
      if (align.horizontal === 'left') nx = 0;
      else if (align.horizontal === 'center') nx = Math.round((doc.width - l.width) / 2);
      else if (align.horizontal === 'right') nx = Math.round(doc.width - l.width);

      if (align.vertical === 'top') ny = 0;
      else if (align.vertical === 'center') ny = Math.round((doc.height - l.height) / 2);
      else if (align.vertical === 'bottom') ny = Math.round(doc.height - l.height);

      return { ...l, x: nx, y: ny };
    }),
  };
}

export function resetLayerTransformInDoc(doc: DocumentTab, layerId: string): DocumentTab {
  return {
    ...doc,
    layers: doc.layers.map((l) => {
      if (l.id !== layerId) return l;
      const w = l.canvas?.width || l.width;
      const h = l.canvas?.height || l.height;
      return {
        ...l,
        width: w,
        height: h,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        flipX: false,
        flipY: false,
      };
    }),
  };
}

export function resizeDocumentInDoc(doc: DocumentTab, newWidth: number, newHeight: number): DocumentTab {
  const w = Math.max(16, Math.min(8192, Math.round(newWidth)));
  const h = Math.max(16, Math.min(8192, Math.round(newHeight)));
  const sx = w / Math.max(1, doc.width);
  const sy = h / Math.max(1, doc.height);

  const nextLayers = doc.layers.map((l) => {
    const nl: Layer = {
      ...l,
      x: Math.round(l.x * sx),
      y: Math.round(l.y * sy),
      width: Math.max(1, Math.round(l.width * sx)),
      height: Math.max(1, Math.round(l.height * sy)),
    };
    if (l.type === 'text' && l.text) {
      nl.text = {
        ...l.text,
        fontSize: Math.max(8, Math.round(l.text.fontSize * Math.min(sx, sy))),
      };
    }
    if (l.mask) {
      const mc = document.createElement('canvas');
      mc.width = w;
      mc.height = h;
      mc.getContext('2d')!.drawImage(l.mask.canvas, 0, 0, w, h);
      nl.mask = { ...l.mask, canvas: mc };
    }
    return nl;
  });

  return {
    ...doc,
    width: w,
    height: h,
    layers: nextLayers,
    selection: null,
  };
}

export function rotateDocumentInDoc(doc: DocumentTab, angle: 90 | -90 | 180): DocumentTab {
  const swap = angle === 90 || angle === -90;
  const nextW = swap ? doc.height : doc.width;
  const nextH = swap ? doc.width : doc.height;

  const rotateCanvas = (src: HTMLCanvasElement): HTMLCanvasElement => {
    const out = document.createElement('canvas');
    out.width = swap ? src.height : src.width;
    out.height = swap ? src.width : src.height;
    const ctx = out.getContext('2d')!;
    ctx.translate(out.width / 2, out.height / 2);
    ctx.rotate((angle * Math.PI) / 180);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
    return out;
  };

  const nextLayers = doc.layers.map((l) => {
    const cx = l.x + l.width / 2;
    const cy = l.y + l.height / 2;
    let ncx = cx;
    let ncy = cy;
    if (angle === 90) {
      ncx = doc.height - cy;
      ncy = cx;
    } else if (angle === -90) {
      ncx = cy;
      ncy = doc.width - cx;
    } else {
      ncx = doc.width - cx;
      ncy = doc.height - cy;
    }
    const nw = swap ? l.height : l.width;
    const nh = swap ? l.width : l.height;
    const nl: Layer = {
      ...l,
      x: Math.round(ncx - nw / 2),
      y: Math.round(ncy - nh / 2),
      width: nw,
      height: nh,
      canvas: l.canvas ? rotateCanvas(l.canvas) : undefined,
      mask: l.mask ? { ...l.mask, canvas: rotateCanvas(l.mask.canvas) } : undefined,
    };
    if (l.type === 'text') {
      nl.rotation = (((l.rotation ?? 0) + angle) % 360 + 360) % 360;
      nl.width = l.width;
      nl.height = l.height;
      nl.x = Math.round(ncx - l.width / 2);
      nl.y = Math.round(ncy - l.height / 2);
    }
    nl.thumbnailUrl = generateLayerThumbnail(nl);
    return nl;
  });

  return {
    ...doc,
    width: nextW,
    height: nextH,
    layers: nextLayers,
    selection: null,
  };
}

export function flipDocumentInDoc(doc: DocumentTab, axis: 'h' | 'v'): DocumentTab {
  const flipCanvas = (src: HTMLCanvasElement): HTMLCanvasElement => {
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext('2d')!;
    ctx.translate(axis === 'h' ? src.width : 0, axis === 'v' ? src.height : 0);
    ctx.scale(axis === 'h' ? -1 : 1, axis === 'v' ? -1 : 1);
    ctx.drawImage(src, 0, 0);
    return out;
  };

  const nextLayers = doc.layers.map((l) => {
    const nx = axis === 'h' ? doc.width - (l.x + l.width) : l.x;
    const ny = axis === 'v' ? doc.height - (l.y + l.height) : l.y;
    const nl: Layer = {
      ...l,
      x: Math.round(nx),
      y: Math.round(ny),
      canvas: l.canvas ? flipCanvas(l.canvas) : undefined,
      mask: l.mask ? { ...l.mask, canvas: flipCanvas(l.mask.canvas) } : undefined,
    };
    nl.thumbnailUrl = generateLayerThumbnail(nl);
    return nl;
  });

  return {
    ...doc,
    layers: nextLayers,
    selection: null,
  };
}

export function cropDocumentInDoc(
  doc: DocumentTab,
  crop: { x: number; y: number; width: number; height: number }
): DocumentTab {
  const x = Math.max(0, Math.round(crop.x));
  const y = Math.max(0, Math.round(crop.y));
  const width = Math.max(8, Math.min(doc.width - x, Math.round(crop.width)));
  const height = Math.max(8, Math.min(doc.height - y, Math.round(crop.height)));

  const nextLayers = doc.layers.map((l) => {
    if (l.type === 'text') {
      return { ...l, x: l.x - x, y: l.y - y };
    }
    if (!l.canvas) return l;
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(l.canvas, l.x - x, l.y - y, l.width || l.canvas.width, l.height || l.canvas.height);
    let nextMask = l.mask;
    if (l.mask) {
      const mc = document.createElement('canvas');
      mc.width = width;
      mc.height = height;
      mc.getContext('2d')!.drawImage(l.mask.canvas, x, y, width, height, 0, 0, width, height);
      nextMask = { ...l.mask, canvas: mc };
    }
    const nl: Layer = { ...l, canvas: c, x: 0, y: 0, width, height, mask: nextMask };
    nl.thumbnailUrl = generateLayerThumbnail(nl);
    return nl;
  });

  const remapMask = (mask: Uint8Array, oldW: number, oldH: number): Uint8Array => {
    const out = new Uint8Array(width * height);
    for (let ny = 0; ny < height; ny++) {
      const oy = y + ny;
      if (oy < 0 || oy >= oldH) continue;
      for (let nx = 0; nx < width; nx++) {
        const ox = x + nx;
        if (ox < 0 || ox >= oldW) continue;
        out[ny * width + nx] = mask[oy * oldW + ox];
      }
    }
    return out;
  };

  const nextAiOps = (doc.aiOperations ?? []).map((op) => {
    const croppedMask = remapMask(op.maskData, doc.width, doc.height);
    return {
      ...op,
      maskData: croppedMask,
      maskPreviewUrl: createMaskPreviewDataUrl(croppedMask, width, height),
      region: {
        x: op.region.x - x,
        y: op.region.y - y,
        width: op.region.width,
        height: op.region.height,
      },
      conversational: op.conversational
        ? {
            ...op.conversational,
            subOperations: op.conversational.subOperations?.map((sub) => {
              const cm = remapMask(sub.maskData, doc.width, doc.height);
              return { ...sub, maskData: cm, maskPreviewUrl: createMaskPreviewDataUrl(cm, width, height) };
            }),
          }
        : undefined,
    };
  });

  return {
    ...doc,
    width,
    height,
    layers: nextLayers,
    aiOperations: nextAiOps,
    selection: null,
  };
}

export function setLayerBlendModeInDoc(doc: DocumentTab, layerId: string, blendMode: BlendMode): DocumentTab {
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id === layerId ? { ...l, blendMode } : l)),
  };
}
