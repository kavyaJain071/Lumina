import { describe, expect, it, vi } from 'vitest';
import { createRectMask, paintSelectionDab } from './selection';
import { tryParseWithSlm } from './slmClient';

describe('Phase 6: Precision Selection Mask Brush Refinement', () => {
  it('adds pixels to selection mask with brush size, hardness, and opacity', () => {
    const sel = paintSelectionDab(null, 40, 40, 20, 20, 10, 100, 100, 'add');
    expect(sel).not.toBeNull();
    expect(sel!.active).toBe(true);
    expect(sel!.mask[20 * 40 + 20]).toBe(255);
    expect(sel!.mask[0]).toBe(0);
    expect(sel!.bounds.width).toBeGreaterThanOrEqual(8);
  });

  it('subtracts pixels from existing selection mask and returns null when empty', () => {
    const rectMask = createRectMask(20, 20, 5, 5, 4, 4);
    let sel = paintSelectionDab(
      { active: true, mask: rectMask, width: 20, height: 20, bounds: { x: 5, y: 5, width: 5, height: 5 }, feather: 0 },
      20,
      20,
      7,
      7,
      2,
      100,
      100,
      'subtract'
    );
    expect(sel).not.toBeNull();
    expect(sel!.mask[7 * 20 + 7]).toBe(0);

    // Subtracting a huge brush over the entire small rect clears selection cleanly to null
    sel = paintSelectionDab(sel, 20, 20, 7, 7, 20, 100, 100, 'subtract');
    expect(sel).toBeNull();
  });
});

describe('Phase 6: Modular SLM Client & Truthful Fallback', () => {
  it('returns null cleanly when SLM reports fallbackRequired / usedSlm=false', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ usedSlm: false, fallbackRequired: true }),
    }) as unknown as typeof fetch;

    const res = await tryParseWithSlm('Brighten the sky');
    expect(res).toBeNull();
    globalThis.fetch = origFetch;
  });

  it('maps validated SLM JSON plan into ConversationalOperationPlan', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        usedSlm: true,
        modelId: 'Qwen/Qwen2.5-0.5B-Instruct',
        plan: {
          summary: 'Warm sky and brighten subject',
          operations: [
            { operationType: 'temperature', region: 'sky', parameters: { temperature: 18 }, label: 'Warm sky' },
            { operationType: 'exposure', region: 'subject', exclude: 'background', parameters: { exposure: 0.35 }, label: 'Brighten subject' },
          ],
        },
      }),
    }) as unknown as typeof fetch;

    const res = await tryParseWithSlm('Warm the sky and brighten the subject');
    expect(res).not.toBeNull();
    expect(res!.modelId).toBe('Qwen/Qwen2.5-0.5B-Instruct');
    expect(res!.plan.operations.length).toBe(2);
    expect(res!.plan.operations[0].region).toEqual({ type: 'semantic', target: 'sky' });
    expect(res!.plan.operations[1].region.type).toBe('combined');
    globalThis.fetch = origFetch;
  });

  it('supports parametric rain atmosphere ("make it raining")', async () => {
    const { parseConversationalCommand } = await import('./intentParser');
    const res = parseConversationalCommand('make it raining');
    expect(res.effects?.rain).toBeGreaterThan(0);
    expect(res.parameters.temperature).toBeLessThan(0);
  });
});

describe('Model plans that name a preset', () => {
  it('keeps the settings the model chose over the preset', async () => {
    const reply = (operation: object) =>
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ usedSlm: true, plan: { operations: [operation] } }) });
    const previous = globalThis.fetch;
    try {
      globalThis.fetch = reply({ operationType: 'adjust', preset: 'overcast', parameters: { temperature: 15 } });
      const own = await tryParseWithSlm('a melancholy autumn afternoon');
      expect(own?.plan.operations[0].parameters).toEqual({ temperature: 15 });

      globalThis.fetch = reply({ operationType: 'adjust', preset: 'overcast', parameters: {} });
      const named = await tryParseWithSlm('grey day');
      expect(named?.plan.operations[0].parameters.temperature).toBe(-8);
    } finally {
      globalThis.fetch = previous;
    }
  });
});

