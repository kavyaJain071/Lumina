import { compositeDocument, generateLayerThumbnail } from './compositor';
import { DEFAULT_ADJUSTMENTS, DocumentTab, Layer } from './types';

export interface SerializedLayer {
  id: string;
  name: string;
  type: Layer['type'];
  visible: boolean;
  locked: boolean;
  opacity: number;
  fill: number;
  blendMode: Layer['blendMode'];
  x: number;
  y: number;
  width: number;
  height: number;
  adjustments: Layer['adjustments'];
  parentId: string | null;
  expanded?: boolean;
  clippingMask?: boolean;
  canvasDataUrl?: string;
  mask?: {
    enabled: boolean;
    inverted: boolean;
    showOverlay: boolean;
    density: number;
    feather: number;
    canvasDataUrl: string;
  };
}

export interface SerializedDocument {
  name: string;
  width: number;
  height: number;
  activeLayerId: string;
  layers: SerializedLayer[];
}

export function serializeDocument(doc: DocumentTab): SerializedDocument {
  return {
    name: doc.name,
    width: doc.width,
    height: doc.height,
    activeLayerId: doc.activeLayerId,
    layers: doc.layers.map((l) => ({
      id: l.id,
      name: l.name,
      type: l.type,
      visible: l.visible,
      locked: l.locked,
      opacity: l.opacity,
      fill: l.fill,
      blendMode: l.blendMode,
      x: l.x,
      y: l.y,
      width: l.width,
      height: l.height,
      adjustments: l.adjustments,
      parentId: l.parentId,
      expanded: l.expanded,
      clippingMask: l.clippingMask,
      canvasDataUrl: l.canvas ? l.canvas.toDataURL('image/png') : undefined,
      mask: l.mask
        ? {
            enabled: l.mask.enabled,
            inverted: l.mask.inverted,
            showOverlay: l.mask.showOverlay,
            density: l.mask.density,
            feather: l.mask.feather,
            canvasDataUrl: l.mask.canvas.toDataURL('image/png'),
          }
        : undefined,
    })),
  };
}

function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

export async function deserializeDocument(
  serialized: SerializedDocument,
  projectId?: string
): Promise<DocumentTab> {
  const layers: Layer[] = [];

  for (const sl of serialized.layers) {
    let canvas: HTMLCanvasElement | undefined;
    if (sl.canvasDataUrl) {
      const img = await loadImageFromUrl(sl.canvasDataUrl);
      canvas = document.createElement('canvas');
      canvas.width = sl.width || img.width;
      canvas.height = sl.height || img.height;
      canvas.getContext('2d')!.drawImage(img, 0, 0);
    }

    let mask: Layer['mask'] | undefined;
    if (sl.mask) {
      const mImg = await loadImageFromUrl(sl.mask.canvasDataUrl);
      const mCanvas = document.createElement('canvas');
      mCanvas.width = serialized.width;
      mCanvas.height = serialized.height;
      mCanvas.getContext('2d')!.drawImage(mImg, 0, 0);
      mask = {
        enabled: sl.mask.enabled,
        inverted: sl.mask.inverted,
        showOverlay: sl.mask.showOverlay,
        density: sl.mask.density,
        feather: sl.mask.feather,
        canvas: mCanvas,
      };
    }

    const layer: Layer = {
      id: sl.id,
      name: sl.name,
      type: sl.type,
      visible: sl.visible,
      locked: sl.locked,
      opacity: sl.opacity,
      fill: sl.fill,
      blendMode: sl.blendMode,
      x: sl.x,
      y: sl.y,
      width: sl.width,
      height: sl.height,
      adjustments: { ...DEFAULT_ADJUSTMENTS, ...sl.adjustments },
      parentId: sl.parentId,
      expanded: sl.expanded,
      clippingMask: sl.clippingMask,
      canvas,
      mask,
    };
    layer.thumbnailUrl = generateLayerThumbnail(layer);
    layers.push(layer);
  }

  return {
    id: crypto.randomUUID(),
    projectId,
    name: serialized.name,
    width: serialized.width,
    height: serialized.height,
    layers,
    activeLayerId: serialized.activeLayerId || layers[0]?.id || '',
    selection: null,
    history: [],
    historyIndex: -1,
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: true,
    snapToGrid: false,
    beforeAfter: false,
    beforeAfterSplit: 50,
    dirty: false,
  };
}

export function exportDocumentAsImage(
  doc: DocumentTab,
  format: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png',
  quality = 0.92
): void {
  const out = document.createElement('canvas');
  out.width = doc.width;
  out.height = doc.height;
  const ctx = out.getContext('2d')!;
  if (format === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
  }
  compositeDocument(doc, ctx);

  const ext = format === 'image/png' ? 'png' : format === 'image/jpeg' ? 'jpg' : 'webp';
  const link = document.createElement('a');
  link.download = `${doc.name.replace(/\.[^.]+$/, '')}.${ext}`;
  link.href = out.toDataURL(format, quality);
  link.click();
}
