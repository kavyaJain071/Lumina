import { compositeDocument, generateLayerThumbnail } from './compositor';
import { AiEditOperation, DEFAULT_ADJUSTMENTS, DocumentTab, Layer } from './types';

export interface SerializedAiOperation {
  id: string;
  kind: AiEditOperation['kind'];
  opacity?: number;
  operationName: string;
  prompt?: string;
  enabled: boolean;
  targetLayerId: string;
  region: AiEditOperation['region'];
  maskPreviewUrl: string;
  maskAreaPercent: number;
  segmentationMethod: string;
  confidence?: number;
  inpaintingModel: string;
  processingMode: AiEditOperation['processingMode'];
  parameters: AiEditOperation['parameters'];
  seed: number;
  processingTimeMs: number;
  resolutionProcessed: string;
  isGenerative: boolean;
  aiFootprintEstimate: string;
  status: AiEditOperation['status'];
  variants: { id: string; seed: number; label: string; patchDataUrl: string }[];
  activeVariantIndex: number;
  createdAt: number;
  conversational?: Omit<NonNullable<AiEditOperation['conversational']>, 'subOperations'> & {
    subOperations?: Array<
      Omit<NonNullable<NonNullable<AiEditOperation['conversational']>['subOperations']>[number], 'maskData'> & {
        maskDataUrl: string;
      }
    >;
  };
}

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
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  flipX?: boolean;
  flipY?: boolean;
  text?: Layer['text'];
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
  aiOperations?: SerializedAiOperation[];
}

export function serializeDocument(doc: DocumentTab): SerializedDocument {
  const committedOps = (doc.aiOperations ?? []).filter((op) => !op.conversational?.isPreview);
  return {
    name: doc.name,
    width: doc.width,
    height: doc.height,
    activeLayerId: doc.activeLayerId,
    aiOperations: committedOps.map((op) => ({
      id: op.id,
      kind: op.kind,
      opacity: op.opacity,
      operationName: op.operationName,
      prompt: op.prompt,
      enabled: op.enabled,
      targetLayerId: op.targetLayerId,
      region: op.region,
      maskPreviewUrl: op.maskPreviewUrl,
      maskAreaPercent: op.maskAreaPercent,
      segmentationMethod: op.segmentationMethod,
      confidence: op.confidence,
      inpaintingModel: op.inpaintingModel,
      processingMode: op.processingMode,
      parameters: op.parameters,
      seed: op.seed,
      processingTimeMs: op.processingTimeMs,
      resolutionProcessed: op.resolutionProcessed,
      isGenerative: op.isGenerative,
      aiFootprintEstimate: op.aiFootprintEstimate,
      status: op.status,
      variants: op.variants.map((v) => ({
        id: v.id,
        seed: v.seed,
        label: v.label,
        patchDataUrl: v.patchCanvas.toDataURL('image/png'),
      })),
      activeVariantIndex: op.activeVariantIndex,
      createdAt: op.createdAt,
      conversational: op.conversational
        ? {
            ...op.conversational,
            subOperations: op.conversational.subOperations?.map(({ maskData, ...s }) => ({
              ...s,
              maskDataUrl: s.maskPreviewUrl,
            })),
          }
        : undefined,
    })),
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
      rotation: l.rotation,
      scaleX: l.scaleX,
      scaleY: l.scaleY,
      flipX: l.flipX,
      flipY: l.flipY,
      text: l.text ? { ...l.text } : undefined,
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
    if (!/^data:image\/(?:png|jpeg|webp);base64,/i.test(url)) {
      reject(new Error('Project images must be embedded raster images'));
      return;
    }
    img.src = url;
  });
}

async function dataUrlToMaskBytes(url: string, width: number, height: number): Promise<Uint8Array> {
  if (!url) return new Uint8Array(width * height);
  const img = await loadImageFromUrl(url);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, width, height);
  const d = ctx.getImageData(0, 0, width, height).data;
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) out[i] = d[p];
  return out;
}

export async function deserializeDocument(
  serialized: SerializedDocument,
  projectId?: string
): Promise<DocumentTab> {
  const validSize = (w: number, h: number) => Number.isSafeInteger(w) && Number.isSafeInteger(h) && w > 0 && h > 0 && w * h <= 32_000_000;
  if (!serialized || typeof serialized.name !== 'string' || !validSize(serialized.width, serialized.height) || !Array.isArray(serialized.layers)) throw new Error('Invalid project');
  const parents = new Map(serialized.layers.map(layer => [layer.id, layer.parentId]));
  if (parents.size !== serialized.layers.length) throw new Error('Duplicate layer identifier');
  for (const layer of serialized.layers) {
    if (!validSize(layer.width, layer.height)) throw new Error('Invalid layer dimensions');
    const seen = new Set<string>([layer.id]);
    let parent = layer.parentId;
    while (parent) {
      if (seen.has(parent)) throw new Error('Invalid layer hierarchy');
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }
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
      rotation: sl.rotation,
      scaleX: sl.scaleX,
      scaleY: sl.scaleY,
      flipX: sl.flipX,
      flipY: sl.flipY,
      text: sl.text ? { ...sl.text } : undefined,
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

  const aiOperations: AiEditOperation[] = [];
  for (const sop of serialized.aiOperations ?? []) {
    const variants: AiEditOperation['variants'] = [];
    for (const sv of sop.variants) {
      const pImg = await loadImageFromUrl(sv.patchDataUrl);
      const pc = document.createElement('canvas');
      pc.width = pImg.width;
      pc.height = pImg.height;
      pc.getContext('2d')!.drawImage(pImg, 0, 0);
      variants.push({ id: sv.id, seed: sv.seed, label: sv.label, patchCanvas: pc });
    }
    const maskBytes = await dataUrlToMaskBytes(sop.maskPreviewUrl, serialized.width, serialized.height);
    const convSubs = sop.conversational?.subOperations
      ? await Promise.all(
          sop.conversational.subOperations.map(async (sub) => ({
            ...sub,
            maskPreviewUrl: sub.maskDataUrl,
            maskData: await dataUrlToMaskBytes(sub.maskDataUrl, serialized.width, serialized.height),
          }))
        )
      : undefined;

    aiOperations.push({
      id: sop.id,
      kind: sop.kind,
      opacity: sop.opacity,
      operationName: sop.operationName,
      prompt: sop.prompt,
      enabled: sop.enabled,
      targetLayerId: sop.targetLayerId,
      region: sop.region,
      maskData: maskBytes,
      maskPreviewUrl: sop.maskPreviewUrl,
      maskAreaPercent: sop.maskAreaPercent,
      segmentationMethod: sop.segmentationMethod,
      confidence: sop.confidence,
      inpaintingModel: sop.inpaintingModel,
      processingMode: sop.processingMode,
      parameters: sop.parameters,
      seed: sop.seed,
      processingTimeMs: sop.processingTimeMs,
      resolutionProcessed: sop.resolutionProcessed,
      isGenerative: sop.isGenerative,
      aiFootprintEstimate: sop.aiFootprintEstimate,
      status: sop.status,
      variants,
      activeVariantIndex: sop.activeVariantIndex,
      createdAt: sop.createdAt,
      conversational: sop.conversational
        ? {
            ...sop.conversational,
            subOperations: convSubs,
          }
        : undefined,
    });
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
    aiOperations,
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
  { quality = 0.92, scale = 1 }: { quality?: number; scale?: number } = {}
): void {
  const cleanDoc: DocumentTab = {
    ...doc,
    aiOperations: (doc.aiOperations ?? []).filter((op) => !op.conversational?.isPreview),
  };
  const out = document.createElement('canvas');
  out.width = cleanDoc.width;
  out.height = cleanDoc.height;
  const ctx = out.getContext('2d')!;
  compositeDocument(cleanDoc, ctx);
  if (format === 'image/jpeg') {
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
  }

  let result = out;
  if (scale !== 1) {
    result = document.createElement('canvas');
    result.width = Math.max(1, Math.round(out.width * scale));
    result.height = Math.max(1, Math.round(out.height * scale));
    result.getContext('2d')!.drawImage(out, 0, 0, result.width, result.height);
  }

  const ext = format === 'image/png' ? 'png' : format === 'image/jpeg' ? 'jpg' : 'webp';
  const link = document.createElement('a');
  link.download = `${cleanDoc.name.replace(/\.[^.]+$/, '')}.${ext}`;
  link.href = result.toDataURL(format, quality);
  link.click();
}

export function buildAiDisclosureReport(doc: DocumentTab) {
  const committedOps = (doc.aiOperations ?? []).filter((op) => !op.conversational?.isPreview);
  return {
    documentName: doc.name,
    dimensions: { width: doc.width, height: doc.height },
    exportedAt: new Date().toISOString(),
    originalImagePreserved: true,
    operations: committedOps.map((op) => ({
      id: op.id,
      operationName: op.operationName,
      enabled: op.enabled,
      classification: op.conversational?.executionType ??
        (op.isGenerative ? 'generative' : op.kind === 'restyle' ? 'parametric' : 'ai-assisted'),
      pixelGeneration: op.conversational ? op.conversational.pixelGeneration : op.isGenerative ? 'Masked region reconstructed' : 'None',
      modelUsed: op.conversational ? op.conversational.modelUsed ?? 'None (Parametric)' : op.inpaintingModel,
      command: op.conversational?.rawCommand,
      interpretedSummary: op.conversational?.interpretedSummary,
      region: op.conversational?.regionLabel ?? `${op.region.width}x${op.region.height}`,
      subOperations: op.conversational?.subOperations?.map((s) => ({
        label: s.label,
        region: s.regionLabel,
        enabled: s.enabled,
        classification: s.executionType,
        adjustments: s.adjustments,
      })),
    })),
  };
}

export function exportAiDisclosureJson(doc: DocumentTab): void {
  const report = buildAiDisclosureReport(doc);
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.download = `${doc.name.replace(/\.[^.]+$/, '')}-ai-disclosure.json`;
  link.href = url;
  link.click();
  URL.revokeObjectURL(url);
}
