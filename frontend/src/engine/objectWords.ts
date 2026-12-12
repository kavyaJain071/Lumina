/** Reads the name of a thing out of a request: "brighten the red car" → "red car". */

const DETERMINERS = new Set(['the', 'that', 'this', 'those', 'these', 'my', 'his', 'her', 'their', 'our', 'a', 'an', 'all']);
const VERBS = new Set(['remove', 'erase', 'delete', 'brighten', 'darken', 'blur', 'sharpen', 'lighten', 'saturate', 'desaturate']);

/** Words that end a name. */
const STOP = new Set(
  ('brighter darker warmer cooler greener bluer redder sharper softer richer lighter bright dark warm cool vivid ' +
    'more less pop stand look looks looking feel on in at to of from by with and or but a an the bit little slightly ' +
    'very much too is are be appear blurry sharp colorful saturated natural out off up down as unchanged alone ' +
    'completely entirely please just only also then so here there some stronger weaker intense bigger smaller ' +
    'larger higher lower next near beside behind under above between feels feel hard dull boring lifeless life punch').split(' ')
);

/** Words that are never the name of an object to find. */
const NOT_OBJECTS = new Set(
  ('image photo photograph picture pic shot scene sky skies cloud clouds background backdrop subject object ' +
    'foreground face faces skin person people portrait model human warmth contrast brightness exposure shadow shadows ' +
    'highlight highlights saturation vibrance light lights lighting sunlight sunshine color colors look effect vignette ' +
    'blur rain tone tones mood intensity edit change adjustment thing things whole entire left right top bottom center ' +
    'middle upper lower half third side corner lot area region part selection it them everything something anything all ' +
    'one same last previous day night morning evening sunset sunrise hour golden blue neon cinematic studio overcast ' +
    'daylight indoor outdoor vibe atmosphere detail details clarity noise temperature tint hue gamma levels layer ' +
    'layers text canvas document image\'s colour photo\'s crop rest previous both').split(' ')
);

const SINGULAR_S = /(?:ss|us|is|glasses|jeans|stairs|scissors)$/;
const IRREGULAR_PLURALS = new Set(['people', 'men', 'women', 'children', 'geese', 'mice']);

export interface ObjectMention {
  query: string;
  plural: boolean;
}

export function isPluralName(word: string): boolean {
  return IRREGULAR_PLURALS.has(word) || (word.endsWith('s') && !SINGULAR_S.test(word));
}

export function findObjectMention(text: string): ObjectMention | null {
  const words = text.toLowerCase().replace(/-/g, ' ').match(/[a-z']+/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    if (!DETERMINERS.has(words[i]) && !VERBS.has(words[i])) continue;
    let start = i + 1;
    while (DETERMINERS.has(words[start])) start++;
    const name: string[] = [];
    for (let j = start; j < words.length && name.length < 3 && !STOP.has(words[j]); j++) name.push(words[j]);
    // "left red car" keeps "red car"; "left half" keeps nothing.
    while (name.length && NOT_OBJECTS.has(name[0])) name.shift();
    const head = name[name.length - 1];
    if (!head || NOT_OBJECTS.has(head) || head.length < 2) continue;
    return { query: name.join(' '), plural: isPluralName(head) || words[i] === 'all' };
  }
  return null;
}
