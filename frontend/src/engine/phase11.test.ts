import { describe, expect, it } from 'vitest';
import { executeAiEditorCommands, planAiEditorActions } from './aiActionPlanner';
import {
  alignLayerInDoc,
  createTextLayerInDoc,
  cropDocumentInDoc,
  resetLayerTransformInDoc,
  resizeDocumentInDoc,
  rotateDocumentInDoc,
  transformLayerInDoc,
  updateTextLayerInDoc,
} from './editorActions';
import { DEFAULT_ADJUSTMENTS, DocumentTab, Layer } from './types';

function makeMockCanvas(width = 800, height = 600): HTMLCanvasElement {
  const ctx = {
    drawImage: () => undefined,
    translate: () => undefined,
    rotate: () => undefined,
    scale: () => undefined,
    fillRect: () => undefined,
    fillText: () => undefined,
    measureText: () => ({ width: 50 }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
  };
  return {
    width,
    height,
    toDataURL: () => 'data:image/png;base64,AAAA',
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
}

function withMockDocument<T>(fn: () => T): T {
  const origDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    createElement: () => makeMockCanvas(100, 100),
  };
  try {
    return fn();
  } finally {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDoc;
  }
}

function makeDoc(): DocumentTab {
  const bg: Layer = {
    id: 'bg-1',
    name: 'Background',
    type: 'raster',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x: 0,
    y: 0,
    width: 800,
    height: 600,
    canvas: makeMockCanvas(800, 600),
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
  };
  const logo: Layer = {
    id: 'logo-1',
    name: 'Brand Logo',
    type: 'raster',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x: 50,
    y: 50,
    width: 200,
    height: 100,
    canvas: makeMockCanvas(200, 100),
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
  };
  return {
    id: 'doc-1',
    name: 'phase11.png',
    width: 800,
    height: 600,
    layers: [logo, bg],
    activeLayerId: 'logo-1',
    aiOperations: [],
    selection: null,
    history: [],
    historyIndex: -1,
    zoom: 1,
    panX: 0,
    panY: 0,
    showGrid: false,
    showRulers: false,
    snapToGrid: false,
    beforeAfter: false,
    beforeAfterSplit: 50,
    dirty: false,
  };
}

describe('Phase 11: Layer Transform, Text, Crop/Resize & AI Editor Control', () => {
  it('preserves aspect ratio by default and supports free transform + alignment + reset', () => {
    const doc = makeDoc();
    const proportional = transformLayerInDoc(doc, 'logo-1', { width: 400, maintainAspectRatio: true });
    expect(proportional.layers[0].width).toBe(400);
    expect(proportional.layers[0].height).toBe(200);

    const free = transformLayerInDoc(doc, 'logo-1', { width: 300, height: 250, maintainAspectRatio: false });
    expect(free.layers[0].width).toBe(300);
    expect(free.layers[0].height).toBe(250);

    const aligned = alignLayerInDoc(free, 'logo-1', { horizontal: 'center', vertical: 'bottom' });
    expect(aligned.layers[0].x).toBe(250);
    expect(aligned.layers[0].y).toBe(350);

    const reset = resetLayerTransformInDoc(aligned, 'logo-1');
    expect(reset.layers[0].width).toBe(200);
    expect(reset.layers[0].height).toBe(100);
    expect(reset.layers[0].rotation).toBe(0);
  });

  it('creates and updates editable text layers without rasterizing', () => {
    withMockDocument(() => {
      const doc = makeDoc();
      const created = createTextLayerInDoc(doc, {
        content: 'Mountain Escape',
        color: '#ffffff',
        fontWeight: 'bold',
        fontSize: 48,
      });
      expect(created.layer.type).toBe('text');
      expect(created.layer.text?.content).toBe('Mountain Escape');
      expect(created.doc.layers).toHaveLength(3);

      const updated = updateTextLayerInDoc(created.doc, created.layer.id, {
        fontSize: 64,
        color: '#fbbf24',
      });
      const tl = updated.layers.find((l) => l.id === created.layer.id)!;
      expect(tl.type).toBe('text');
      expect(tl.text?.fontSize).toBe(64);
      expect(tl.text?.color).toBe('#fbbf24');
    });
  });

  it('keeps document resize, document rotation, and crop distinct', () => {
    withMockDocument(() => {
      const doc = makeDoc();
      const resized = resizeDocumentInDoc(doc, 400, 300);
      expect(resized.width).toBe(400);
      expect(resized.height).toBe(300);
      expect(resized.layers[0].width).toBe(100);

      const rotated = rotateDocumentInDoc(doc, 90);
      expect(rotated.width).toBe(600);
      expect(rotated.height).toBe(800);

      const cropped = cropDocumentInDoc(doc, { x: 100, y: 100, width: 300, height: 300 });
      expect(cropped.width).toBe(300);
      expect(cropped.height).toBe(300);
    });
  });

  it('keeps spatial scopes in the conversational planner and still recognizes size requests', () => {
    const doc = makeDoc();
    for (const command of ['Can you improve the left half?', 'Brighten the lower half']) {
      const plan = planAiEditorActions(command, doc);
      expect(plan.commands).toEqual([]);
      expect(plan.remainingAdjustmentClauses).toEqual([command]);
    }
    expect(planAiEditorActions('Make it half its current size', doc).commands[0]?.parameters.scale).toBe(0.5);
  });

  it('executes natural-language AI editor commands through the shared action registry', () => {
    withMockDocument(() => {
      let doc = makeDoc();

      const cmds = [
        'Move the selected image to the right',
        'Make it half its current size',
        'Rotate it 10 degrees clockwise',
        'Center the logo',
        "Add white text 'Mountain Escape' at the top in bold",
        'Make the text larger',
        'Change the logo opacity to 70%',
        'Hide the background layer',
        'Duplicate the selected layer',
        'Crop the image to a square',
      ];

      for (const c of cmds) {
        const plan = planAiEditorActions(c, doc);
        expect(plan.commands.length).toBeGreaterThanOrEqual(1);
        const exec = executeAiEditorCommands(doc, plan.commands);
        expect(exec.executedDescriptions.length).toBeGreaterThanOrEqual(1);
        doc = exec.doc;
      }

      expect(doc.width).toBe(600);
      expect(doc.height).toBe(600);
      const textLayer = doc.layers.find((l) => l.type === 'text');
      expect(textLayer?.text?.content).toBe('Mountain Escape');
      expect(textLayer?.text?.fontSize).toBeGreaterThan(44);
      const logoLayer = doc.layers.find((l) => l.id === 'logo-1');
      expect(logoLayer?.opacity).toBe(70);
      expect(logoLayer?.rotation).toBe(10);
      const bgLayer = doc.layers.find((l) => l.id === 'bg-1');
      expect(bgLayer?.visible).toBe(false);

      // Compound: Editor Action + Parametric Adjustment split
      const compound = planAiEditorActions("Add gold text 'Explore More' at the bottom and warm the image", doc);
      expect(compound.commands).toHaveLength(1);
      expect(compound.commands[0].action).toBe('create_text_layer');
      expect(compound.remainingAdjustmentClauses).toEqual(['warm the image']);
    });
  });
});
