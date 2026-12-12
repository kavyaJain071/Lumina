/** Turns typos and everyday phrasing into the words the rule parser knows. */
/** Whole sentences about how something feels, turned into the edit they ask for. */
const INTENTS: [RegExp, string][] = [
  // Follow-ups on the last edit.
  [/^(?:(?:just )?a (?:bit|little|touch) less|slightly less|less please|(?:that(?:'s| is) )?(?:a bit )?too much)$/i, 'less'],
  [/^(?:(?:just )?a (?:bit|little|touch) more|slightly more|more|more please|not enough)$/i, 'stronger'],
  [/^(.+?) (?:is|looks|feels) (?:so |very |really |a bit |kind of )?(?:boring|dull|lifeless)(?:[,.]? *(?:please )?give (?:it|them) (?:some|more) life)?$/i, 'make $1 pop'],
  [/^give (.+?) (?:some|more) (?:life|punch)$/i, 'make $1 pop'],
  [/^(.+?) (?:needs|could use) (?:more|some|a bit more) (?:punch|life|pop)$/i, 'make $1 pop'],
  [/^(?!.*\bsubject\b)(?:make )?(.+?) (?:should )?stand out(?: more)?$/i, 'make $1 pop'],
  [/^(.+?) (?:is|looks|are) (?:really |a bit )?hard to see$/i, 'brighten $1'],
  [/^i (?:can ?not|can't|can barely|can hardly) (?:really |barely )?see (.+)$/i, 'brighten $1'],
  [/^(?:make it|give it|it should)\b.*\bco[sz]y\b.*$/i, 'make it warmer'],
  [/^(?:it|the (?:photo|picture|image)) (?:feels|looks) (?:too )?cold$/i, 'make it warmer'],
];

const REWRITES: [RegExp, string][] = [
  [/\b(?:brigten|brigthen|brightn|brigther)\b/gi, 'brighten'],
  [/\bbrigh?ter\b/gi, 'brighter'],
  [/\b(?:darkn|drken)\b/gi, 'darken'],
  [/\bcontrats\b/gi, 'contrast'],
  [/\b(?:satration|saturaton|saturtion)\b/gi, 'saturation'],
  [/\bbac?kgorund\b|\bbackgroud\b|\bbg\b/gi, 'background'],
  [/\bcolour(s|ful)?\b/gi, 'color$1'],
  [/\blight(?:en)? up\b/gi, 'brighten'],
  [/\b(?:greener|bluer)\b/gi, 'more saturated'],
  [/\bclean (?:up|away) (?=(?:the|that|those|these) (?!photo|image|picture|shot))/gi, 'remove '],
  [/\b(?:way )?too bright\b/gi, 'darker'],
  [/\btoo (?:warm|orange|yellow)\b/gi, 'cooler'],
  [/\btoo blue\b/gi, 'warmer'],
  [/\btoo (?:saturated|colorful)\b/gi, 'less saturated'],
  [/\bblur(?:ry)? out\b/gi, 'blur'],
  [/\b(?:bokeh|out of focus|depth of field)\b/gi, 'blur'],
  [/\bb ?(?:&|and) ?w\b/gi, 'black and white'],
];

export function normalizeWording(command: string): string {
  const sentence = command.trim().replace(/[.!]+$/, '');
  const intent = INTENTS.find(([pattern]) => pattern.test(sentence));
  const meant = intent ? sentence.replace(intent[0], intent[1]) : command;
  return REWRITES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), meant);
}
