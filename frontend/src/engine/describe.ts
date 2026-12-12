/** Says what an edit did, in everyday words. */
import { PlannedOperationItem } from './operationPlanner';

export function placeName(regionLabel: string): string {
  if (/^entire image$/i.test(regionLabel)) return 'the whole photo';
  if (/^current selection$|^selected area$/i.test(regionLabel)) return 'the selected area';
  // A side cuts an area ("the left half of the sky") but picks one of several things
  // ("the person on the right"), the same way the region resolver treats it.
  const [area, part] = regionLabel.toLowerCase().split(' ∩ ');
  if (part && /half|third|quarter|corner|side|center|centre/.test(part)) {
    if (/^(sky|background|foreground|subject|main subject)$/.test(area)) return `the ${part} of the ${area}`;
    const side = part.match(/^(left|right|top|bottom) (?:half|third|side)$/)?.[1];
    if (side === 'left' || side === 'right') return `the ${area} on the ${side}`;
    return side ? `the ${area} at the ${side}` : `the ${area} in the ${part}`;
  }
  return `the ${regionLabel.toLowerCase().replace(/ ∩ /g, ' within ').replace(/ ∪ /g, ' and ')}`;
}

/** Setting name, word when raised, word when lowered. */
const WORDS: [string, string, string][] = [
  ['exposure', 'brighter', 'darker'],
  ['brightness', 'brighter', 'darker'],
  ['temperature', 'warmer', 'cooler'],
  ['contrast', 'more contrast', 'less contrast'],
  ['saturation', 'richer color', 'muted color'],
  ['vibrance', 'richer color', 'muted color'],
  ['shadows', 'lifted shadows', 'deeper shadows'],
  ['highlights', 'brighter highlights', 'softer highlights'],
  ['tint', 'pink tint', 'green tint'],
  ['blur', 'blurred', 'blurred'],
  ['sharpen', 'sharper', 'softer'],
  ['vignette', 'lighter edges', 'darker edges'],
  ['rain', 'rain', 'rain'],
];

function joinWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

function changes(item: PlannedOperationItem): string[] {
  if (item.presetName) return [`a ${item.presetName} look`];
  const values: Record<string, number | undefined> = { ...item.parameters, ...item.effects };
  let words = [
    ...new Set(WORDS.filter(([key]) => values[key]).map(([key, up, down]) => (values[key]! > 0 ? up : down))),
  ];
  if (values.saturation === -100) words = words.map((w) => (w === 'muted color' ? 'black and white' : w));
  if (item.lighting) words.push(`light from the ${item.lighting.direction.replace('_', ' ')}`);
  return words.length ? words : ['an adjustment'];
}

export function describeEdits(items: PlannedOperationItem[]): string {
  // "warmer and brighter on the sky", not one sentence part per setting.
  const byPlace = new Map<string, string[]>();
  for (const item of items) {
    const place = placeName(item.regionLabel);
    byPlace.set(place, [...new Set([...(byPlace.get(place) ?? []), ...changes(item)])]);
  }
  return `Done: ${[...byPlace].map(([place, words]) => `${joinWords(words)} on ${place}`).join('; ')}.`;
}
