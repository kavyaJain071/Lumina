/** Requests to replace something, add something, or restyle the photo. */
import { RegionSpec } from './types';
import { findObjectMention, isPluralName } from './objectWords';

export interface GenerativeRequest {
  kind: 'replace' | 'add' | 'restyle';
  prompt: string;
}

export type GenerativeMatch =
  | { refusal: string }
  | { request: GenerativeRequest; region: RegionSpec; regionLabel: string };

export const IDENTITY_REFUSAL =
  'Face, age and identity edits are outside what this editor does. I can change the lighting on a portrait instead.';
export const ARTIST_REFUSAL =
  'I don’t copy a named artist’s style. Name a medium instead, such as watercolor, oil painting or pencil sketch.';

const STYLES =
  /\b(water[ -]?colou?r|oil painting|pencil sketch|sketch|charcoal drawing|line art|anime|cartoon|comic(?: book)?|pixel art|impressionist(?: painting)?|ink wash|ink drawing|pop art|claymation|low poly|stained glass|painting)\b/;

export function isLocalWatercolor(kind: GenerativeRequest['kind'], prompt: string): boolean {
  return kind === 'restyle' && /\bwater[ -]?colou?r\b/i.test(prompt);
}

// The artist names must match REFUSED_PROMPT in ai-service/app/services/slm_service.py.
const NAMED_ARTIST =
  /\b(?:style|manner) of\s+(?!a\b|an\b|the\b)|\b(?:like|by)\s+(?:picasso|van gogh|monet|banksy|hockney|kusama|warhol|dali|dalí|ghibli|miyazaki|rembrandt|klimt)\b|\b(?:picasso|van gogh|monet|banksy|hockney|kusama|warhol|ghibli|miyazaki|klimt|murakami|koons|rutkowski|beeple|shinkai|artgerm)\b/;
/** "a painting by <someone>" names whoever's style the person wants. */
const BY_SOMEONE = /^\s+(?:art(?:work)?\s+|style\s+)?by\s+(?!a\b|an\b|the\b|hand\b)\w/;
const IDENTITY = /\b(face|eyes?|nose|lips?|mouth|teeth|skin|hair|beard|age|smile|body|weight)\b/;
const RESHAPE = /\b(slim(?:mer)?|thinner|fatter|younger|older|bigger|smaller|longer|shorter|reshape)\b/;
/** Values that are ordinary adjustments, not new content. */
const ADJUSTMENT_VALUE =
  /^(?:be\s+|look\s+)?(?:a\s+(?:bit|little)\s+|slightly\s+|more\s+|less\s+)?(warm|cool|bright|dark|soft|sharp|vivid|saturated|colorful|blur|black and white|monochrome|grayscale|golden hour|sunset|blue hour|morning|overcast|cinematic|dramatic|neon|studio|daylight)/;
const ADJUSTMENT_WORD =
  /\b(light|lighting|glow|sunlight|contrast|warmth|saturation|brightness|exposure|shadows?|highlights?|vignette|blur|rain|grain|sharpness|vibrance|temperature|tint|text|layer|logo|more|less)\b/;

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function regionFor(target: string): { region: RegionSpec; regionLabel: string } {
  const word = target.replace(/^(?:the|this|that|my)\s+/, '').trim();
  if (/^(sky|clouds)$/.test(word)) return { region: { type: 'semantic', target: 'sky' }, regionLabel: 'Sky' };
  if (/^(background|backdrop|bg)$/.test(word)) {
    return { region: { type: 'semantic', target: 'background' }, regionLabel: 'Background' };
  }
  const mention = findObjectMention(`the ${word}`);
  const query = mention?.query ?? word;
  return {
    region: { type: 'object', query, ...(isPluralName(query.split(' ').pop()!) && { plural: true }) },
    regionLabel: capitalize(query),
  };
}

export function matchGenerativeRequest(command: string): GenerativeMatch | null {
  const text = command.trim().toLowerCase().replace(/[.!?]+$/, '').replace(/^(?:please\s+|can you\s+|could you\s+|now\s+)+/, '');

  if (NAMED_ARTIST.test(text)) return { refusal: ARTIST_REFUSAL };

  const aboutSomeone = IDENTITY.test(text) || /\bmake (?:me|him|her|them|us)\b/.test(text);
  if (aboutSomeone && RESHAPE.test(text)) return { refusal: IDENTITY_REFUSAL };

  const style = text.match(STYLES);
  if (style && /\b(make|turn|convert|style|restyle|paint|render|transform|give)\b/.test(text)) {
    if (BY_SOMEONE.test(text.slice(style.index! + style[0].length))) return { refusal: ARTIST_REFUSAL };
    return {
      request: { kind: 'restyle', prompt: `${style[1]} artwork of the same scene` },
      region: { type: 'global', target: 'entire_image' },
      regionLabel: 'Entire Image',
    };
  }

  const replace = text.match(
    /^(?:replace|swap(?: out)?|change|turn|transform)\s+(.+?)\s+(?:with|to|into|for)\s+(.+)$/
  );
  if (replace) {
    const [, target, value] = replace;
    if (ADJUSTMENT_VALUE.test(value) || ADJUSTMENT_WORD.test(target) || /^\d/.test(value)) return null;
    if (/^(?:it|this|that|the (?:image|photo|picture))$/.test(target)) return null;
    if (IDENTITY.test(target) || IDENTITY.test(value)) return { refusal: IDENTITY_REFUSAL };
    return { request: { kind: 'replace', prompt: value }, ...regionFor(target) };
  }

  const add = text.match(/^(?:add|insert|put|place|draw|generate)\s+((?:a|an|some|two|three)\s+.+)$/);
  if (add && !ADJUSTMENT_WORD.test(add[1])) {
    if (IDENTITY.test(add[1])) return { refusal: IDENTITY_REFUSAL };
    return {
      request: { kind: 'add', prompt: add[1] },
      region: { type: 'global', target: 'current_selection' },
      regionLabel: 'Painted area',
    };
  }
  return null;
}
