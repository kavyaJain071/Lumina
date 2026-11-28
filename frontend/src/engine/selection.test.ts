import { describe, expect, it } from 'vitest';
import {
  combineSelections,
  createEllipseMask,
  createPolygonMask,
  createRectMask,
  invertSelection,
} from './selection';

describe('Selection Engine', () => {
  it('creates rectangular and elliptical masks and combines with add/subtract', () => {
    const rect = createRectMask(20, 20, 2, 2, 6, 6);
    const sel1 = combineSelections(null, rect, 20, 20, 'replace');
    expect(sel1).not.toBeNull();
    expect(sel1!.bounds).toEqual({ x: 2, y: 2, width: 7, height: 7 });

    const rect2 = createRectMask(20, 20, 10, 10, 4, 4);
    const added = combineSelections(sel1, rect2, 20, 20, 'add');
    expect(added!.mask[12 * 20 + 12]).toBe(255);
    expect(added!.mask[4 * 20 + 4]).toBe(255);

    const subtracted = combineSelections(added, rect2, 20, 20, 'subtract');
    expect(subtracted!.mask[12 * 20 + 12]).toBe(0);
    expect(subtracted!.mask[4 * 20 + 4]).toBe(255);
  });

  it('creates elliptical and polygon masks and supports inversion', () => {
    const ellipse = createEllipseMask(20, 20, 4, 4, 10, 10);
    expect(ellipse[9 * 20 + 9]).toBe(255);
    expect(ellipse[0]).toBe(0);

    const poly = createPolygonMask(20, 20, [
      { x: 2, y: 2 },
      { x: 10, y: 2 },
      { x: 6, y: 10 },
    ]);
    expect(poly[4 * 20 + 6]).toBe(255);

    const sel = combineSelections(null, ellipse, 20, 20, 'replace');
    const inv = invertSelection(sel!);
    expect(inv!.mask[0]).toBe(255);
    expect(inv!.mask[9 * 20 + 9]).toBe(0);
  });
});
