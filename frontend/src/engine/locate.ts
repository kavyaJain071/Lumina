/** Finds things in the photo by name, and picks which one the person meant. */
import { pngBase64ToMaskUint8 } from './smartRemove';
import { SpatialTarget } from './types';

export interface LocatedInstance {
  label: string;
  confidence: number;
  /** Fractions of the image size. */
  box: { x: number; y: number; width: number; height: number };
  areaPercent: number;
  mask: Uint8Array;
}

export interface LocateResult {
  instances: LocatedInstance[];
  modelUsed: string;
  device: string;
}

export class RegionNotFoundError extends Error {
  constructor(public query: string) {
    super(`I couldn't find ${query === 'subject' ? 'a main subject' : `"${query}"`} in this photo, so I changed nothing. Try another word, or tap the object first.`);
    this.name = 'RegionNotFoundError';
  }
}

export class LocateUnavailableError extends Error {
  constructor(query: string) {
    super(`The AI service isn't running, so I can't find "${query}". Start it and try again, or tap or brush the area yourself.`);
    this.name = 'LocateUnavailableError';
  }
}

export class AmbiguousRegionError extends Error {
  constructor(public query: string, public choices: { instance: number; label: string }[]) {
    super(`I found ${choices.length} matches for "${query}". Which one?`);
    this.name = 'AmbiguousRegionError';
  }
}

export async function locateObjects(
  layerCanvas: HTMLCanvasElement,
  query: string,
  signal?: AbortSignal
): Promise<LocateResult> {
  const { width, height } = layerCanvas;
  let res: Response;
  try {
    res = await fetch('/api/ai/locate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ imageBase64: layerCanvas.toDataURL('image/png'), query }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new LocateUnavailableError(query);
  }
  if (!res.ok) throw new LocateUnavailableError(query);

  const json = (await res.json()) as {
    modelUsed: string;
    device: string;
    instances: (Omit<LocatedInstance, 'mask'> & { maskBase64: string })[];
  };
  const instances = await Promise.all(
    json.instances.map(async ({ maskBase64, ...instance }) => ({
      ...instance,
      mask: await pngBase64ToMaskUint8(maskBase64, width, height),
    }))
  );
  // Left to right, so "the second one" means the same thing every time.
  instances.sort((a, b) => a.box.x + a.box.width / 2 - (b.box.x + b.box.width / 2));
  return { instances, modelUsed: json.modelUsed, device: json.device };
}

const centerX = (i: LocatedInstance) => i.box.x + i.box.width / 2;
const centerY = (i: LocatedInstance) => i.box.y + i.box.height / 2;

/** Higher score = more clearly at the named position. */
function positionScore(instance: LocatedInstance, position: SpatialTarget): number {
  const x = centerX(instance);
  const y = centerY(instance);
  let score = 0;
  if (position.includes('left')) score += 1 - x;
  if (position.includes('right')) score += x;
  if (position.includes('top')) score += 1 - y;
  if (position.includes('bottom')) score += y;
  if (position === 'center' || position === 'center_third' || position === 'middle_third') {
    score = 1 - Math.hypot(x - 0.5, y - 0.5);
  }
  return score;
}

function onSide(instance: LocatedInstance, position: SpatialTarget): boolean {
  if (position.includes('left') && centerX(instance) >= 0.5) return false;
  if (position.includes('right') && centerX(instance) <= 0.5) return false;
  if (position.includes('top') && centerY(instance) >= 0.5) return false;
  if (position.includes('bottom') && centerY(instance) <= 0.5) return false;
  return true;
}

export function describeChoices(instances: LocatedInstance[]): { instance: number; label: string }[] {
  const names = instances.map((_, i) => {
    if (instances.length === 2) return i === 0 ? 'Left one' : 'Right one';
    if (instances.length === 3) return ['Left one', 'Middle one', 'Right one'][i];
    return `No. ${i + 1} from the left`;
  });
  return names.map((label, instance) => ({ instance, label }));
}

export function pickInstances(
  instances: LocatedInstance[],
  options: { query: string; plural?: boolean; position?: SpatialTarget; instance?: number }
): LocatedInstance[] {
  const { query, plural, position, instance } = options;
  if (instances.length === 0) throw new RegionNotFoundError(query);
  if (instance !== undefined) return [instances[Math.min(instance, instances.length - 1)]];
  if (position) {
    if (plural) {
      const matching = instances.filter((i) => onSide(i, position));
      if (matching.length === 0) throw new RegionNotFoundError(`${query} there`);
      return matching;
    }
    return [instances.reduce((best, i) => (positionScore(i, position) > positionScore(best, position) ? i : best))];
  }
  if (plural || instances.length === 1) return instances;

  const bySize = [...instances].sort((a, b) => b.areaPercent - a.areaPercent);
  if (bySize[0].areaPercent > bySize[1].areaPercent * 2.5) return [bySize[0]];
  throw new AmbiguousRegionError(query, describeChoices(instances));
}
