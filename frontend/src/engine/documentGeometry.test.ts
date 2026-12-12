import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getLayerStateSignature } from './compositor';
import { flipDocumentInDoc, resizeDocumentInDoc, rotateDocumentInDoc } from './editorActions';
import { AiEditOperation, DEFAULT_ADJUSTMENTS, DocumentTab, LightDirection } from './types';

function makeCanvas(width = 0, height = 0): HTMLCanvasElement {
  const noop = () => undefined;
  return {
    width,
    height,
    toDataURL: () => 'data:image/png;base64,AAAA',
    getContext: () => ({
      drawImage: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      fillRect: noop,
      putImageData: noop,
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    }),
  } as unknown as HTMLCanvasElement;
}

const global = globalThis as { document?: unknown };
const originalDocument = global.document;
beforeEach(() => {
  global.document = { createElement: () => makeCanvas() };
});
afterEach(() => {
  global.document = originalDocument;
});

const W = 4;
const H = 2;

/** A 4x2 document whose edits cover only the top-left pixel. */
function makeDoc(direction: LightDirection = 'left'): DocumentTab {
  const mask = () => new Uint8Array([255, 0, 0, 0, 0, 0, 0, 0]);
  const base = {
    enabled: true,
    targetLayerId: 'layer-1',
    maskPreviewUrl: '',
    parameters: { dilation: 0, feather: 0, includeShadow: false },
    activeVariantIndex: 0,
  };
  const lighting = { direction, intensity: 0.3, softness: 0.5, warmth: 0, falloff: 1 };
  return {
    id: 'doc-1',
    width: W,
    height: H,
    layers: [
      {
        id: 'layer-1', name: 'Photo', type: 'raster', visible: true, locked: false, opacity: 100, fill: 100,
        blendMode: 'normal', x: 0, y: 0, width: W, height: H, canvas: makeCanvas(W, H),
        adjustments: { ...DEFAULT_ADJUSTMENTS }, parentId: null,
      },
    ],
    aiOperations: [
      {
        ...base, id: 'remove', kind: 'smart-remove', region: { x: 0, y: 0, width: 2, height: 1 }, maskData: mask(),
        variants: [{ id: 'v1', seed: 1, label: 'LaMa Output', patchCanvas: makeCanvas(2, 1) }],
      },
      {
        ...base, id: 'relight', kind: 'relight', region: { x: 0, y: 0, width: W, height: H }, maskData: mask(), variants: [],
        conversational: { lighting, subOperations: [{ id: 'sub', maskData: mask(), maskPreviewUrl: '', lighting }] },
      },
    ] as unknown as AiEditOperation[],
    selection: null,
  } as unknown as DocumentTab;
}

function inspect(doc: DocumentTab) {
  const [remove, relight] = doc.aiOperations!;
  const sub = relight.conversational!.subOperations![0];
  for (const mask of [remove.maskData, relight.maskData, sub.maskData]) {
    expect(mask).toHaveLength(doc.width * doc.height);
    expect(Array.from(mask)).toEqual(Array.from(remove.maskData));
  }
  const patch = remove.variants[0].patchCanvas;
  expect([patch.width, patch.height]).toEqual([remove.region.width, remove.region.height]);
  expect(relight.conversational!.lighting!.direction).toBe(sub.lighting!.direction);
  const pixel = remove.maskData.indexOf(255);
  return { x: pixel % doc.width, y: Math.floor(pixel / doc.width), region: remove.region, light: sub.lighting!.direction };
}

describe('AI edits follow document geometry', () => {
  it.each([
    [90, { x: 1, y: 0, region: { x: 1, y: 0, width: 1, height: 2 }, light: 'top' }],
    [-90, { x: 0, y: 3, region: { x: 0, y: 2, width: 1, height: 2 }, light: 'bottom' }],
    [180, { x: 3, y: 1, region: { x: 2, y: 1, width: 2, height: 1 }, light: 'right' }],
  ] as const)('rotates masks, patches and light by %s degrees', (angle, expected) => {
    expect(inspect(rotateDocumentInDoc(makeDoc(), angle))).toEqual(expected);
  });

  it.each([
    ['h', { x: 3, y: 0, region: { x: 2, y: 0, width: 2, height: 1 }, light: 'bottom_right' }],
    ['v', { x: 0, y: 1, region: { x: 0, y: 1, width: 2, height: 1 }, light: 'top_left' }],
  ] as const)('flips masks, patches and light on axis %s', (axis, expected) => {
    expect(inspect(flipDocumentInDoc(makeDoc('bottom_left'), axis))).toEqual(expected);
  });

  it('returns to the original placement after four quarter turns', () => {
    let doc = makeDoc('top_left');
    for (let i = 0; i < 4; i++) doc = rotateDocumentInDoc(doc, 90);
    expect(inspect(doc)).toEqual(inspect(makeDoc('top_left')));
  });

  it('keeps a local edit local after resizing', () => {
    const resized = resizeDocumentInDoc(makeDoc(), 40, 20);
    const [remove, relight] = resized.aiOperations!;
    expect(remove.region).toEqual({ x: 0, y: 0, width: 20, height: 10 });
    expect([remove.variants[0].patchCanvas.width, remove.variants[0].patchCanvas.height]).toEqual([20, 10]);
    const mask = relight.conversational!.subOperations![0].maskData;
    expect(mask).toHaveLength(40 * 20);
    expect(mask[0]).toBe(255);
    expect(mask[39]).toBe(0);
    expect(mask[19 * 40]).toBe(0);
  });

  it('keeps full masks full and leaves the source document unchanged', () => {
    const doc = makeDoc();
    doc.aiOperations![0].maskData.fill(255);
    const before = Array.from(doc.aiOperations![1].maskData);
    const resized = resizeDocumentInDoc(doc, 37, 23);
    expect(resized.aiOperations![0].maskData.every((v) => v === 255)).toBe(true);
    expect(Array.from(doc.aiOperations![1].maskData)).toEqual(before);
  });

  it('invalidates cached region masks when the image is flipped', () => {
    const doc = makeDoc();
    expect(getLayerStateSignature(doc, 'layer-1')).toBe(getLayerStateSignature(doc, 'layer-1'));
    expect(getLayerStateSignature(flipDocumentInDoc(doc, 'h'), 'layer-1')).not.toBe(getLayerStateSignature(doc, 'layer-1'));
  });
});
