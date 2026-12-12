/** Says what an edit did, in everyday words. */
import { PlannedOperationItem } from './operationPlanner';

export function placeName(regionLabel: string): string {
  if (/^entire image$/i.test(regionLabel)) return 'the whole photo';
  if (/^current selection$|^selected area$/i.test(regionLabel)) return 'the selected area';
  return `the ${regionLabel.toLowerCase()}`;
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
