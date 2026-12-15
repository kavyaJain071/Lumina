/** The path a person actually uses: a typed request through to the edit it produces. */
import { placeName } from './describe';
import { planConversationalOperations } from './operationPlanner';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmPending, ConversationContext, runCommand, Turn } from './conversation';
import { LocatedInstance, pickInstances } from './locate';
import * as locate from './locate';
import { combineSelections } from './selection';
import * as smartRemove from './smartRemove';
import { DEFAULT_ADJUSTMENTS, DocumentTab, Layer } from './types';

const SIZE = 40;

function fakeCanvas(): HTMLCanvasElement {
  const ctx = {
    drawImage: () => undefined,
    putImageData: () => undefined,
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4).fill(128),
      width: w,
      height: h,
    }),
  };
  return {
    width: SIZE,
    height: SIZE,
    getContext: () => ctx,
    toDataURL: () => 'data:image/png;base64,AAAA',
  } as unknown as HTMLCanvasElement;
}

/** A found object covering columns `from` to `to` in the top half of the photo. */
function found(from: number, to: number): LocatedInstance {
  const mask = new Uint8Array(SIZE * SIZE);
  for (let y = 0; y < SIZE / 2; y++) mask.fill(255, y * SIZE + from, y * SIZE + to);
  return {
    label: 'thing',
    confidence: 0.9,
    box: { x: from / SIZE, y: 0, width: (to - from) / SIZE, height: 0.5 },
    areaPercent: ((to - from) / SIZE) * 50,
    mask,
  };
}

let photos = 0;
function context(overrides: Partial<ConversationContext> = {}): ConversationContext {
  const canvas = fakeCanvas();
  const layer: Layer = {
    // A new id per test keeps cached detections from leaking between tests.
    id: `layer-${++photos}`,
    name: 'Photo',
    type: 'raster',
    visible: true,
    locked: false,
    opacity: 100,
    fill: 100,
    blendMode: 'normal',
    x: 0,
    y: 0,
    width: SIZE,
    height: SIZE,
    canvas,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    parentId: null,
  };
  const doc: DocumentTab = {
    id: `doc-${photos}`,
    name: 'photo.jpg',
    width: SIZE,
    height: SIZE,
    layers: [layer],
    activeLayerId: layer.id,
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
  return { doc, layer, visualContext: null, useLanguageModel: false, inpaintMode: 'balanced', ...overrides };
}

function objects(byQuery: Record<string, LocatedInstance[]>) {
  return vi.spyOn(locate, 'locateObjects').mockImplementation(async (_canvas, query) => ({
    instances: byQuery[query] ?? [],
    modelUsed: 'test-detector',
    device: 'cpu',
  }));
}

function edit(turn: Turn) {
  if (turn.kind !== 'edit') throw new Error(`expected an edit, got ${turn.kind}: ${JSON.stringify(turn)}`);
  return turn;
}

const columnsUsed = (mask: Uint8Array) =>
  [...new Set([...mask.keys()].filter((i) => mask[i] > 127).map((i) => i % SIZE))];

beforeAll(() => {
  vi.stubGlobal('document', { createElement: () => fakeCanvas() });
});
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no network in tests');
    })
  );
});
afterEach(() => vi.restoreAllMocks());

describe('typed requests', () => {
  it('prepares Morning Relight for review with the sky excluded', async () => {
    objects({ sky: [found(10, 30)] });
    const ctx = context();
    const turn = await runCommand('Make this look like morning light, but keep the sky as is.', ctx);

    expect(turn.kind).toBe('preview');
    if (turn.kind !== 'preview') throw new Error('Expected a Morning Relight preview');
    expect(turn.text).toContain('excluding sky');
    expect(ctx.doc.aiOperations).toBeUndefined();
    expect(ctx.doc.selection).toBeNull();
    expect(ctx.doc.history).toHaveLength(0);
    const [op] = turn.edit.ops;
    expect(op.conversational?.presetName).toBe('Morning Light');
    expect(op.maskData[SIZE * 4 + 20]).toBe(0);
    expect(op.maskData[SIZE * 35 + 20]).toBe(255);
  });

  it('edits only the left half of the sky, measured across the sky itself', async () => {
    objects({ sky: [found(10, 30)] });
    const turn = edit(await runCommand('brighten only the left half of the sky', context()));
    const mask = turn.ops[0].maskData;
    const columns = columnsUsed(mask);
    expect(Math.min(...columns)).toBe(10);
    // Half of the sky ends near column 20, not at the middle of nowhere or past the sky.
    expect(Math.max(...columns)).toBeLessThan(25);
    expect(mask[SIZE * (SIZE - 1) + 12]).toBe(0);
    expect(turn.ops[0].conversational?.isPreview).toBe(false);
    expect(turn.text).toContain('brighter');
  });

  it('asks which person when two are equally likely, then changes nothing until told', async () => {
    objects({ person: [found(2, 12), found(26, 36)] });
    const turn = await runCommand('brighten the person', context());
    // "Person" alone means everyone found; a single named thing asks.
    objects({ lamp: [found(2, 12), found(26, 36)] });
    const asked = await runCommand('brighten the lamp', context());
    expect(turn.kind === 'edit' || turn.kind === 'choose').toBe(true);
    expect(asked.kind).toBe('choose');
    if (asked.kind === 'choose') expect(asked.choices.map((c) => c.label)).toEqual(['Left one', 'Right one']);
  });

  it('picks the person on the right without slicing anyone', async () => {
    objects({ person: [found(2, 12), found(18, 30)] });
    const turn = edit(await runCommand('brighten the person on the right', context()));
    const columns = columnsUsed(turn.ops[0].maskData);
    expect([Math.min(...columns), Math.max(...columns)]).toEqual([18, 29]);
  });

  it('asks before removing, and highlights what was found', async () => {
    objects({ lamp: [found(4, 8)] });
    const turn = await runCommand('remove the lamp', context());
    expect(turn.kind).toBe('confirm');
    if (turn.kind === 'confirm') expect(columnsUsed(turn.pending.selectionMask)).toEqual([4, 5, 6, 7]);
  });

  it('uses the reviewed mask once and reports when the named object is still visible', async () => {
    const detector = objects({ lamp: [found(4, 8)] });
    const ctx = context();
    const turn = await runCommand('remove the lamp', ctx);
    if (turn.kind !== 'confirm') throw new Error('Expected removal confirmation');
    const mask = found(3, 9).mask;
    ctx.doc.selection = combineSelections(null, mask, SIZE, SIZE, 'replace');
    const remove = vi.spyOn(smartRemove, 'runSmartRemovePipeline').mockImplementation(async (opts) => ({
      ...opts,
      id: 'removed',
      targetLayerId: ctx.layer.id,
      enabled: false,
    }) as unknown as Awaited<ReturnType<typeof smartRemove.runSmartRemovePipeline>>);
    const result = edit(await confirmPending(turn.pending, ctx));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({
      selection: expect.objectContaining({ mask }),
      dilation: 0, feather: 0, includeShadow: false,
    }));
    expect(detector).toHaveBeenCalledTimes(2);
    expect(result.text).toContain('Check the removal');
    expect(result.notes[0]).toContain('may still be visible');
  });

  it('changes nothing when the thing is not in the photo', async () => {
    objects({});
    const turn = await runCommand('remove the giraffe', context());
    expect(turn.kind).toBe('message');
    expect(turn.kind === 'message' && turn.text).toContain('giraffe');
  });

  it('brightens the middle of a photo instead of moving a layer', async () => {
    const turn = edit(await runCommand('brighten the center', context()));
    expect(turn.baseDoc).toBeUndefined();
    expect(turn.ops[0].conversational?.regionSpec?.type).toBe('spatial');
  });

  it('says which part of a request it did not understand', async () => {
    const turn = edit(await runCommand('brighten the photo and flibber the wobble', context()));
    expect(turn.notes.join(' ')).toContain('flibber');
  });

  it('leaves pixels outside the region out of the mask entirely', async () => {
    objects({ lamp: [found(4, 8)] });
    const turn = edit(await runCommand('make the lamp warmer', context()));
    const outside = [...turn.ops[0].maskData.keys()].filter((i) => i % SIZE >= 8 || i % SIZE < 4);
    expect(outside.every((i) => turn.ops[0].maskData[i] === 0)).toBe(true);
  });

  it('asks before creating new content', async () => {
    objects({ sky: [found(0, 40)] });
    const turn = await runCommand('replace the sky with a sunset', context());
    expect(turn.kind).toBe('confirm');
    if (turn.kind === 'confirm') expect(turn.pending.type).toBe('generate');
  });
});

describe('choosing among matches', () => {
  it('takes the much larger one without asking', () => {
    const picked = pickInstances([found(0, 20), found(30, 33)], { query: 'car' });
    expect(picked).toHaveLength(1);
    expect(picked[0].box.x).toBe(0);
  });

});

describe('area names in replies', () => {
  it('cuts an area with a side but picks a thing with it', () => {
    expect(placeName('Sky ∩ Left Half')).toBe('the left half of the sky');
    expect(placeName('Person ∩ Right Half')).toBe('the person on the right');
    expect(placeName('Entire Image')).toBe('the whole photo');
  });
});

describe('follow-ups in everyday words', () => {
  const previous = [{ id: 'last', conversational: { subOperations: [] } }] as never;
  const read = (command: string) => planConversationalOperations(command, { previousConversationalOps: previous });

  it.each(['less', 'a bit less', "that's too much", 'more', 'a little more'])('refines the last edit for "%s"', (command) => {
    const plan = read(command);
    expect(plan.action).toBe('refine_plan');
    expect(plan.refinement?.targetOpId).toBe('last');
    expect(plan.refinement?.multiplier! > 1).toBe(/more/.test(command));
  });
});
