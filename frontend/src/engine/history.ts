import { cloneCanvas } from './compositor';
import { AiEditOperation, DocumentTab, HistoryEntry, HistorySnapshot, Layer } from './types';

const MAX_HISTORY = 40;

export function cloneAiOperation(op: AiEditOperation): AiEditOperation {
  return {
    ...op,
    region: { ...op.region },
    maskData: new Uint8Array(op.maskData),
    parameters: { ...op.parameters },
    variants: op.variants.map((v) => ({
      ...v,
      patchCanvas: cloneCanvas(v.patchCanvas),
    })),
  };
}

export function cloneLayer(layer: Layer): Layer {
  return {
    ...layer,
    adjustments: { ...layer.adjustments },
    canvas: layer.canvas ? cloneCanvas(layer.canvas) : undefined,
    mask: layer.mask
      ? {
          ...layer.mask,
          canvas: cloneCanvas(layer.mask.canvas),
        }
      : undefined,
  };
}

export function createSnapshot(doc: DocumentTab): HistorySnapshot {
  return {
    width: doc.width,
    height: doc.height,
    layers: doc.layers.map(cloneLayer),
    activeLayerId: doc.activeLayerId,
    selection: doc.selection
      ? {
          ...doc.selection,
          mask: new Uint8Array(doc.selection.mask),
          bounds: { ...doc.selection.bounds },
        }
      : null,
    aiOperations: doc.aiOperations ? doc.aiOperations.map(cloneAiOperation) : [],
  };
}

export function pushHistory(doc: DocumentTab, label: string): DocumentTab {
  const entry: HistoryEntry = {
    id: crypto.randomUUID(),
    label,
    timestamp: Date.now(),
    snapshot: createSnapshot(doc),
  };

  const sliced = doc.history.slice(0, doc.historyIndex + 1);
  sliced.push(entry);
  if (sliced.length > MAX_HISTORY) {
    sliced.shift();
  }

  return {
    ...doc,
    history: sliced,
    historyIndex: sliced.length - 1,
    dirty: true,
  };
}

export function applyHistoryIndex(doc: DocumentTab, index: number): DocumentTab {
  if (index < 0 || index >= doc.history.length) return doc;
  const snap = doc.history[index].snapshot;
  return {
    ...doc,
    width: snap.width,
    height: snap.height,
    layers: snap.layers.map(cloneLayer),
    activeLayerId: snap.activeLayerId,
    selection: snap.selection
      ? {
          ...snap.selection,
          mask: new Uint8Array(snap.selection.mask),
          bounds: { ...snap.selection.bounds },
        }
      : null,
    aiOperations: snap.aiOperations ? snap.aiOperations.map(cloneAiOperation) : [],
    historyIndex: index,
    dirty: true,
  };
}
