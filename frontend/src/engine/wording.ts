/** Turns typos and everyday phrasing into the words the rule parser knows. */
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
  return REWRITES.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), command);
}
