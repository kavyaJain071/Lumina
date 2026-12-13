import {
  AiEditOperation,
  BasicAdjustments,
  DirectionalLightParams,
  LightDirection,
  LocalEffectParams,
  RegionSpec,
  SemanticTarget,
  SpatialTarget,
} from './types';
import { findObjectMention } from './objectWords';

export type IntentAction =
  | 'adjust'
  | 'lighting'
  | 'preset'
  | 'effect'
  | 'refine'
  | 'undo'
  | 'redo'
  | 'clarify';

export interface ParsedConversationalIntent {
  action: IntentAction;
  operation: string;
  region: RegionSpec;
  regionLabel: string;
  parameters: Partial<BasicAdjustments>;
  lighting?: DirectionalLightParams;
  effects?: LocalEffectParams;
  presetName?: string;
  refineDelta?: {
    intensityMultiplier?: number; // e.g. 0.7 for "less intense", 1.3 for "more intense"
    parameterDeltas?: Partial<BasicAdjustments>;
    lightingSoftnessDelta?: number;
    overrideRegion?: RegionSpec;
    overrideRegionLabel?: string;
  };
  referenceOpId?: string;
  confidence: number;
  requiresClarification: boolean;
  clarificationQuestion?: string;
  summary: string;
}

export interface PresetDefinition {
  id: string;
  label: string;
  adjustments: Partial<BasicAdjustments>;
  lighting?: DirectionalLightParams;
  effects?: LocalEffectParams;
}

export const CONVERSATIONAL_PRESETS: Record<string, PresetDefinition> = {
  golden_hour: {
    id: 'golden_hour',
    label: 'Golden Hour',
    adjustments: {
      temperature: 28,
      tint: 6,
      exposure: 0.25,
      highlights: -12,
      shadows: 18,
      saturation: 14,
      vibrance: 18,
    },
    lighting: {
      direction: 'top_left',
      intensity: 0.28,
      softness: 0.85,
      warmth: 45,
      falloff: 1.0,
    },
  },
  sunset: {
    id: 'sunset',
    label: 'Warm Sunset',
    adjustments: {
      temperature: 36,
      tint: 10,
      exposure: 0.15,
      highlights: -18,
      shadows: 14,
      saturation: 18,
      contrast: 10,
    },
    lighting: {
      direction: 'top_right',
      intensity: 0.32,
      softness: 0.9,
      warmth: 55,
      falloff: 1.1,
    },
  },
  morning_light: {
    id: 'morning_light',
    label: 'Morning Light',
    adjustments: {
      temperature: 12,
      exposure: 0.12,
      highlights: -12,
      shadows: 16,
      contrast: -6,
      vibrance: 10,
    },
    lighting: {
      direction: 'top_left',
      intensity: 0.22,
      softness: 0.9,
      warmth: 20,
      falloff: 0.9,
    },
  },
  overcast: {
    id: 'overcast',
    label: 'Overcast',
    adjustments: {
      temperature: -8,
      contrast: -12,
      highlights: -15,
      shadows: 15,
      saturation: -10,
    },
  },
  soft_daylight: {
    id: 'soft_daylight',
    label: 'Soft Daylight',
    adjustments: {
      temperature: 4,
      exposure: 0.2,
      highlights: -8,
      shadows: 18,
      contrast: -4,
      vibrance: 8,
    },
  },
  blue_hour: {
    id: 'blue_hour',
    label: 'Blue Hour',
    adjustments: {
      temperature: -32,
      tint: 6,
      exposure: -0.2,
      highlights: -14,
      shadows: 10,
      contrast: 10,
      saturation: 8,
    },
  },
  neon_night: {
    id: 'neon_night',
    label: 'Neon Night',
    adjustments: {
      exposure: -0.35,
      temperature: -18,
      tint: 28,
      contrast: 24,
      shadows: -12,
      saturation: 24,
    },
  },
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic',
    adjustments: {
      contrast: 22,
      highlights: -18,
      shadows: 12,
      temperature: -6,
      saturation: -8,
      vibrance: 12,
    },
    effects: {
      vignette: -28,
    },
  },
  studio_lighting: {
    id: 'studio_lighting',
    label: 'Studio Lighting',
    adjustments: {
      contrast: 14,
      exposure: 0.18,
      highlights: -8,
      shadows: 16,
      temperature: 2,
    },
    lighting: {
      direction: 'top',
      intensity: 0.26,
      softness: 0.8,
      warmth: 5,
      falloff: 1.0,
    },
  },
  warm_indoor: {
    id: 'warm_indoor',
    label: 'Warm Indoor',
    adjustments: {
      temperature: 24,
      tint: 4,
      shadows: 12,
      contrast: 6,
    },
  },
  cool_indoor: {
    id: 'cool_indoor',
    label: 'Cool Indoor',
    adjustments: {
      temperature: -20,
      tint: -4,
      highlights: -6,
      contrast: 8,
    },
  },
  dramatic: {
    id: 'dramatic',
    label: 'Dramatic Lighting',
    adjustments: {
      contrast: 30,
      highlights: -20,
      shadows: -16,
      exposure: -0.1,
      vibrance: 10,
    },
    effects: {
      vignette: -38,
    },
  },
};

function detectMagnitude(text: string): number {
  if (/\b(tiny bit|slightly|a little|a bit|subtle|gently|mildly|touch)\b/.test(text)) {
    return 0.55;
  }
  if (/\b(very|much|a lot|significantly|dramatically|strongly|way|super|heavily)\b/.test(text)) {
    return 1.6;
  }
  return 1.0;
}

export function formatRegionLabel(region: RegionSpec): string {
  if (region.type === 'tonal') return region.target === 'shadows' ? 'Shadows' : 'Highlights';
  if (region.type === 'global') {
    if (region.target === 'current_selection') return 'Current Selection';
    if (region.target === 'current_layer') return 'Current Layer';
    return 'Entire Image';
  }
  if (region.type === 'spatial') {
    return region.target
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }
  if (region.type === 'semantic' || region.type === 'object') {
    const name = region.type === 'object' ? region.query : region.target;
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  const left = formatRegionLabel(region.left);
  const right = formatRegionLabel(region.right);
  if (region.op === 'exclude') return `${left} (excluding ${right})`;
  if (region.op === 'intersect') return `${left} ∩ ${right}`;
  return `${left} ∪ ${right}`;
}

function parseSpatialTarget(text: string): SpatialTarget | null {
  if (/\bleft third\b/.test(text)) return 'left_third';
  if (/\bcenter third\b/.test(text)) return 'center_third';
  if (/\bright third\b/.test(text)) return 'right_third';
  if (/\btop third\b/.test(text)) return 'top_third';
  if (/\bmiddle third\b/.test(text)) return 'middle_third';
  if (/\bbottom third\b/.test(text)) return 'bottom_third';
  if (/\b(upper left|top left|top-left|upper-left)\b/.test(text)) return 'top_left';
  if (/\b(upper right|top right|top-right|upper-right)\b/.test(text)) return 'top_right';
  if (/\b(lower left|bottom left|bottom-left|lower-left)\b/.test(text)) return 'bottom_left';
  if (/\b(lower right|bottom right|bottom-right|lower-right)\b/.test(text)) return 'bottom_right';
  if (/\b(left half|left side|left)\b/.test(text)) return 'left_half';
  if (/\b(right half|right side|right)\b/.test(text)) return 'right_half';
  if (/\b(top half|upper half|top side|top)\b/.test(text)) return 'top_half';
  if (/\b(bottom half|lower half|bottom side|bottom)\b/.test(text)) return 'bottom_half';
  if (/\b(center|middle)\b/.test(text)) return 'center';
  return null;
}

function parseSemanticTarget(text: string): SemanticTarget | null {
  if (/\b(sky|skies|clouds)\b/.test(text)) return 'sky';
  if (/\b(face|faces|skin|portrait)\b/.test(text)) return 'face';
  if (/\b(person|people|human|model)\b/.test(text)) return 'person';
  if (/\b(subject|object|foreground|main object)\b/.test(text)) return 'subject';
  if (/\b(background|bg|backdrop|behind)\b/.test(text)) return 'background';
  return null;
}

export function extractRegionSpec(
  rawText: string,
  hasActiveSelection: boolean
): { region: RegionSpec; label: string } {
  const text = rawText.toLowerCase();

  // Check for explicit exclusions like "keep the subject unchanged", "don't touch the face", "keep the skin natural"
  const exclusionMatch = text.match(
    /(?:keep(?:ing)?|leave|leaving)\s+(?:the\s+)?(subject|background|sky|person|face|skin)\s+(?:unchanged|alone|as is|as it is|untouched|natural)|(?:don't|do not)\s+(?:touch|change|affect|modify)\s+(?:the\s+)?(subject|background|sky|person|face|skin)|(?:excluding|except|without(?:\s+(?:changing|affecting|touching|modifying))?|not)\s+(?:the\s+)?(subject|background|sky|person|face|skin)/
  );
  const rawExcluded = exclusionMatch?.[1] || exclusionMatch?.[2] || exclusionMatch?.[3];
  const excludedWord = (rawExcluded === 'skin' ? 'face' : rawExcluded) as SemanticTarget | undefined;

  // "Keep the red car as it is" / "except the dog"
  const objectExclusion = exclusionMatch
    ? null
    : text.match(/\bkeep(?:ing)?\s+([a-z' -]+?)\s+(?:unchanged|alone|as is|as it is|untouched)\b/) ??
      text.match(/\b(?:except(?: for)?|excluding|without (?:changing|touching|affecting)|(?:don't|do not) (?:touch|change))\s+([a-z' -]+)/);
  const excludedObject = objectExclusion ? findObjectMention(objectExclusion[1].replace(/^(?!the\b)/, 'the ')) : null;

  // Strip exclusion clause when detecting the primary target region
  const matched = exclusionMatch ?? (excludedObject ? objectExclusion : null);
  const primaryText = matched ? text.replace(matched[0], ' ') : text;

  const hasSelectionRef = /\b(selection|selected|this area|masked)\b/.test(primaryText);
  const pointsAtSomething =
    /\b(this|that|these|those|it|them)\b/.test(primaryText) && !/\b(this|that)\s+(photo|image|picture|pic|shot)\b/.test(primaryText);
  const object = findObjectMention(primaryText);
  const semantic = parseSemanticTarget(primaryText);
  const spatial = parseSpatialTarget(primaryText);
  const plural = /\b(people|persons|faces|everyone|everybody)\b/.test(primaryText);

  let primary: RegionSpec;
  if (hasActiveSelection && (hasSelectionRef || (pointsAtSomething && !semantic && !spatial))) {
    primary = { type: 'global', target: 'current_selection' };
  } else {
    const named: RegionSpec | null = object
      ? { type: 'object', query: object.query, ...(object.plural && { plural: true }) }
      : semantic
        ? { type: 'semantic', target: semantic, ...(plural && { plural: true }) }
        : null;
    if (named && spatial) {
      primary = { type: 'combined', op: 'intersect', left: named, right: { type: 'spatial', target: spatial } };
    } else {
      primary = named ?? (spatial ? { type: 'spatial', target: spatial } : { type: 'global', target: 'entire_image' });
    }
  }

  const excludedSpec: RegionSpec | null = excludedWord
    ? { type: 'semantic', target: excludedWord }
    : excludedObject
      ? { type: 'object', query: excludedObject.query, ...(excludedObject.plural && { plural: true }) }
      : null;
  // Avoid excluding the exact same region from itself
  if (excludedSpec && formatRegionLabel(primary) !== formatRegionLabel(excludedSpec)) {
    const combined: RegionSpec = { type: 'combined', op: 'exclude', left: primary, right: excludedSpec };
    return { region: combined, label: formatRegionLabel(combined) };
  }

  return { region: primary, label: formatRegionLabel(primary) };
}

function parseLightDirection(text: string): LightDirection {
  if (/\b(upper left|top left|top-left|upper-left)\b/.test(text)) return 'top_left';
  if (/\b(upper right|top right|top-right|upper-right)\b/.test(text)) return 'top_right';
  if (/\b(lower left|bottom left|bottom-left|lower-left)\b/.test(text)) return 'bottom_left';
  if (/\b(lower right|bottom right|bottom-right|lower-right)\b/.test(text)) return 'bottom_right';
  if (/\b(top|above)\b/.test(text)) return 'top';
  if (/\b(bottom|below)\b/.test(text)) return 'bottom';
  if (/\b(left)\b/.test(text)) return 'left';
  if (/\b(right)\b/.test(text)) return 'right';
  return 'top_left';
}

function isRelativeRefinement(text: string): boolean {
  return (
    /^a bit\s+(?:warmer|cooler)[.!?]*$/.test(text) ||
    /\b(previous|last|that|earlier)\s+(edit|adjustment|lighting|effect|preset)\b/.test(text) ||
    /^(a little|slightly|more|less|make it|reduce|increase|softer|stronger|warmer|cooler|brighter|darker)\b/.test(
      text.trim()
    ) ||
    /\b(less intense|more intense|reduce the effect|tone it down|dial it back|keep everything else)\b/.test(text) ||
    /\bapply that (only )?to\b/.test(text)
  );
}

/**
 * Layer 1: Deterministic, rule-based natural-language intent parser.
 * Produces validated structured operations without executing arbitrary code.
 */
export function parseConversationalCommand(
  rawCommand: string,
  options: {
    hasActiveSelection?: boolean;
    previousConversationalOps?: AiEditOperation[];
    visualContext?: {
      lighting?: {
        exposure?: string;
        temperature?: string;
        highlight_clip_pct?: number;
        mean_luminance?: number;
      };
    } | null;
  } = {}
): ParsedConversationalIntent {
  const trimmed = rawCommand.trim();
  const text = trimmed.toLowerCase()
    .replace(/\bblue(?:\s|[-\u2010-\u2014])+hour\b/g, 'blue hour')
    .replace(/\bmornng(?=\s+light\b)/g, 'morning');
  const prevOps = options.previousConversationalOps ?? [];
  const latestOp = prevOps.length > 0 ? prevOps[prevOps.length - 1] : undefined;

  if (!trimmed || trimmed.length < 2) {
    return {
      action: 'clarify',
      operation: 'clarify',
      region: { type: 'global', target: 'entire_image' },
      regionLabel: 'Entire Image',
      parameters: {},
      confidence: 0,
      requiresClarification: true,
      clarificationQuestion: 'Please enter a lighting or adjustment instruction, such as "Brighten the sky a little" or "Make this look like golden hour".',
      summary: 'Waiting for instruction',
    };
  }

  // 1. Undo / Redo commands
  if (/\bundo\b/.test(text)) {
    return {
      action: 'undo',
      operation: 'undo',
      region: { type: 'global', target: 'entire_image' },
      regionLabel: 'History',
      parameters: {},
      referenceOpId: latestOp?.id,
      confidence: 0.98,
      requiresClarification: false,
      summary: 'Undo the last editing operation',
    };
  }

  if (/\bredo\b/.test(text)) {
    return {
      action: 'redo',
      operation: 'redo',
      region: { type: 'global', target: 'entire_image' },
      regionLabel: 'History',
      parameters: {},
      confidence: 0.98,
      requiresClarification: false,
      summary: 'Redo the last undone operation',
    };
  }

  // 2. Unsupported generative / out-of-scope requests -> clarify rather than hallucinate
  if (/\b(replace|turn .+ into|transform .+ into|add a (?:car|dog|cat|person|tree|house)|generate|draw a)\b/.test(text)) {
    return {
      action: 'clarify',
      operation: 'unsupported',
      region: { type: 'global', target: 'entire_image' },
      regionLabel: 'Entire Image',
      parameters: {},
      confidence: 0.2,
      requiresClarification: true,
      clarificationQuestion:
        'Conversational AI handles parametric lighting, color, tone, and blur adjustments. To remove an object, use the Smart Remove (R) tool. What lighting or color adjustment would you like?',
      summary: 'Unsupported generative edit requested',
    };
  }

  // 3. Relative refinement of previous Edit Card
  if (
    latestOp?.conversational &&
    isRelativeRefinement(text) &&
    !/\b(sky|face|golden hour|sunset|cinematic|blue hour|sunlight|sunny|sunshine|rocks|foreground|people|person)\b/.test(text)
  ) {
    const mag = detectMagnitude(text);
    const refineDelta: ParsedConversationalIntent['refineDelta'] = {};
    const parts: string[] = [];

    if (/\b(less intense|reduce the effect|tone it down|dial it back|weaker|less|subtle)\b/.test(text)) {
      refineDelta.intensityMultiplier = mag > 1.2 ? 0.5 : 0.72;
      parts.push(`reduce intensity (${Math.round(refineDelta.intensityMultiplier * 100)}%)`);
    } else if (/\b(more intense|stronger|boost|increase previous|more of)\b/.test(text)) {
      refineDelta.intensityMultiplier = mag > 1.2 ? 1.5 : 1.3;
      parts.push(`increase intensity (${Math.round(refineDelta.intensityMultiplier * 100)}%)`);
    }

    if (/\bsofter\b/.test(text)) {
      refineDelta.lightingSoftnessDelta = 0.2;
      refineDelta.intensityMultiplier = refineDelta.intensityMultiplier ?? 0.85;
      parts.push('soften lighting');
    }

    const deltas: Partial<BasicAdjustments> = {};
    if (/\bwarmer\b/.test(text)) {
      deltas.temperature = Math.round(12 * mag);
      parts.push(`+${deltas.temperature} temperature`);
    }
    if (/\bcooler\b/.test(text)) {
      deltas.temperature = -Math.round(12 * mag);
      parts.push(`${deltas.temperature} temperature`);
    }
    if (/\b(brighter|lighter)\b/.test(text)) {
      deltas.exposure = Number((0.25 * mag).toFixed(2));
      parts.push(`+${deltas.exposure} EV`);
    }
    if (/\bdarker\b/.test(text)) {
      deltas.exposure = Number((-0.25 * mag).toFixed(2));
      parts.push(`${deltas.exposure} EV`);
    }
    if (/\bcontrast\b/.test(text)) {
      const sign = /\b(less|reduce|lower)\b/.test(text) ? -1 : 1;
      deltas.contrast = sign * Math.round(12 * mag);
      parts.push(`${deltas.contrast > 0 ? '+' : ''}${deltas.contrast} contrast`);
    }
    if (Object.keys(deltas).length > 0) {
      refineDelta.parameterDeltas = deltas;
    }

    const regionOverrideMatch = text.match(/\bapply that (?:only )?to (?:the )?(background|sky|subject|left half|right half)\b/);
    if (regionOverrideMatch) {
      const { region, label } = extractRegionSpec(regionOverrideMatch[1], Boolean(options.hasActiveSelection));
      refineDelta.overrideRegion = region;
      refineDelta.overrideRegionLabel = label;
      parts.push(`retarget to ${label}`);
    }

    if (parts.length > 0) {
      return {
        action: 'refine',
        operation: 'refine_previous',
        region: refineDelta.overrideRegion ?? latestOp.conversational.regionSpec,
        regionLabel: refineDelta.overrideRegionLabel ?? latestOp.conversational.regionLabel,
        parameters: deltas,
        refineDelta,
        referenceOpId: latestOp.id,
        confidence: 0.9,
        requiresClarification: false,
        summary: `Refine "${latestOp.operationName}": ${parts.join(', ')}`,
      };
    }
  }

  // Extract target region (global, semantic, spatial, or combined/excluded)
  const { region, label: regionLabel } = extractRegionSpec(trimmed, Boolean(options.hasActiveSelection));
  const mag = detectMagnitude(text);

  // 4. Conversational Lighting Presets
  const presetMatchers: [RegExp, string][] = [
    [/\b(golden hour)\b/, 'golden_hour'],
    [/\b(warm sunset|sunset)\b/, 'sunset'],
    [/\b(morning light|morning)\b/, 'morning_light'],
    [/\b(overcast|cloudy)\b/, 'overcast'],
    [/\b(soft daylight|daylight)\b/, 'soft_daylight'],
    [/\b(blue hour|twilight)\b/, 'blue_hour'],
    [/\bneon night\b/, 'neon_night'],
    [/\b(cinematic|film look|filmic)\b/, 'cinematic'],
    [/\b(studio light|studio lighting)\b/, 'studio_lighting'],
    [/\b(warm indoor|indoor warm)\b/, 'warm_indoor'],
    [/\b(cool indoor|indoor cool)\b/, 'cool_indoor'],
    [/\b(dramatic)\b/, 'dramatic'],
  ];

  for (const [regex, presetKey] of presetMatchers) {
    if (regex.test(text)) {
      const preset = CONVERSATIONAL_PRESETS[presetKey];
      return {
        action: 'preset',
        operation: presetKey,
        region,
        regionLabel,
        parameters: { ...preset.adjustments },
        lighting: preset.lighting ? { ...preset.lighting } : undefined,
        effects: preset.effects ? { ...preset.effects } : undefined,
        presetName: preset.label,
        confidence: 0.93,
        requiresClarification: false,
        summary: `Apply ${preset.label} preset to ${regionLabel}`,
      };
    }
  }

  // 5. Directional Lighting ("add soft light coming from the upper left", etc.)
  if (/\b(light|glow|sunlight|sunbeam|illumination)\b/.test(text) && /\b(from|coming from|upper|lower|top|bottom|left|right)\b/.test(text)) {
    const source = text.match(/\bfrom\s+(?:the\s+)?((?:(?:upper|lower|top|bottom)[\s-]+)?(?:left|right)|top|bottom|above|below)\b/);
    const direction = parseLightDirection(source?.[1].replace(/\s+/g, ' ') ?? text);
    const scope = source
      ? extractRegionSpec(text.replace(source[0], ' '), Boolean(options.hasActiveSelection))
      : { region, label: regionLabel };
    const softness = /\b(soft|gentle|diffused)\b/.test(text) ? 0.9 : /\b(hard|harsh|sharp)\b/.test(text) ? 0.35 : 0.75;
    const warmth = /\b(warm|golden|sun)\b/.test(text) ? 35 : /\b(cool|blue|cold)\b/.test(text) ? -28 : 12;
    const intensity = Number(Math.min(0.85, 0.38 * mag).toFixed(2));
    return {
      action: 'lighting',
      operation: 'directional_light',
      region: scope.region,
      regionLabel: scope.label,
      parameters: {},
      lighting: {
        direction,
        intensity,
        softness,
        warmth,
        falloff: 1.0,
      },
      confidence: 0.92,
      requiresClarification: false,
      summary: `Add directional light from ${direction.replace('_', ' ')} on ${scope.label}`,
    };
  }

  // 5b. Natural Sunlight / Sunny Look (with or without explicit direction)
  if (/\b(sunlight|sunny|sunshine|sunbeam|sunlit)\b/.test(text)) {
    const reduce = /\b(reduce|less|decrease|lower|dim|remove)\b/.test(text);
    const sign = reduce ? -1 : 1;
    const isBrightAlready =
      Boolean(options.visualContext?.lighting?.exposure?.includes('overexposed')) ||
      (options.visualContext?.lighting?.highlight_clip_pct ?? 0) > 4;

    const expVal = reduce
      ? Number((-0.3 * mag).toFixed(2))
      : Number(((isBrightAlready ? 0.16 : 0.28) * mag).toFixed(2));
    const tempVal = sign * Math.round(12 * mag);
    const hiVal = reduce ? -Math.round(14 * mag) : isBrightAlready ? 4 : Math.round(10 * mag);
    const shVal = sign * Math.round(12 * mag);
    const vibVal = sign * Math.round(8 * mag);

    return {
      action: 'lighting',
      operation: reduce ? 'reduce_sunlight' : 'enhance_sunlight',
      region,
      regionLabel,
      parameters: {
        exposure: expVal,
        temperature: tempVal,
        highlights: hiVal,
        shadows: shVal,
        vibrance: vibVal,
      },
      lighting: reduce
        ? undefined
        : {
            direction: 'top_left',
            intensity: Number(Math.min(0.45, 0.22 * mag).toFixed(2)),
            softness: 0.82,
            warmth: 28,
            falloff: 1.0,
          },
      confidence: 0.92,
      requiresClarification: false,
      summary: `${reduce ? 'Reduce sunlight' : 'Enhance natural sunlight'} on ${regionLabel}`,
    };
  }

  // 6. Parametric Adjustments & Local Effects (supports multi-parameter commands)
  const parameters: Partial<BasicAdjustments> = {};
  const effects: LocalEffectParams = {};
  const ops: string[] = [];

  // Exposure / Brightness (synonyms: lift the lighting, illumination, too dark, washed out)
  if (/\b(brighten|brighter|lighter|lighten|lift exposure|increase exposure|more light|lift the lighting|increase.*illumination|brighter appearance|too dark|underexposed)\b/.test(text)) {
    const targetsHalfOfSky =
      region.type === 'combined' && region.op === 'intersect' &&
      region.left.type === 'semantic' && region.left.target === 'sky' &&
      region.right.type === 'spatial' && (region.right.target === 'left_half' || region.right.target === 'right_half');
    parameters.exposure = targetsHalfOfSky && mag === 1 ? 0.6 : Number((0.45 * mag).toFixed(2));
    ops.push(`Exposure +${parameters.exposure} EV`);
  } else if (/\b(darken|darker|dim|reduce exposure|decrease exposure|less light|overexposed)\b/.test(text)) {
    parameters.exposure = Number((-0.45 * mag).toFixed(2));
    ops.push(`Exposure ${parameters.exposure} EV`);
  } else if (/\b(washed out)\b/.test(text)) {
    parameters.exposure = Number((-0.3 * mag).toFixed(2));
    parameters.highlights = -Math.round(24 * mag);
    parameters.contrast = Math.round(16 * mag);
    ops.push(`Exposure ${parameters.exposure} EV`, `Highlights ${parameters.highlights}`, `Contrast +${parameters.contrast}`);
  }

  // Temperature (Warm / Cool, synonyms: too cold, bit of warmth, warm tones)
  if (/\b(warm|warmer|warmth|warm up|too cold|orange tones)\b/.test(text)) {
    parameters.temperature = Math.round(20 * mag);
    ops.push(`Temperature +${parameters.temperature}`);
  } else if (/\b(cool|cooler|colder|cool down)\b/.test(text)) {
    parameters.temperature = -Math.round(20 * mag);
    ops.push(`Temperature ${parameters.temperature}`);
  }

  // Highlights / Harsh lighting
  if (/\b(highlight|highlights)\b/.test(text)) {
    const reduce = /\b(reduce|lower|decrease|less|recover|tone down|bring down|darker)\b/.test(text);
    parameters.highlights = (reduce ? -1 : 1) * Math.round(30 * mag);
    ops.push(`Highlights ${parameters.highlights > 0 ? '+' : ''}${parameters.highlights}`);
  } else if (/\b(harsh lighting|softer look)\b/.test(text) || (/^\s*(?:make it\s+)?softer\s*\.?\s*$/.test(text))) {
    parameters.highlights = -Math.round(18 * mag);
    parameters.contrast = -Math.round(14 * mag);
    parameters.shadows = Math.round(12 * mag);
    ops.push(`Highlights ${parameters.highlights}`, `Contrast ${parameters.contrast}`, `Shadows +${parameters.shadows}`);
  }

  // Shadows
  if (/\b(shadow|shadows)\b/.test(text) && !/\bcooler\b/.test(text)) {
    const reduce = /\b(darken|deepen|lower|reduce|decrease|darker)\b/.test(text);
    parameters.shadows = (reduce ? -1 : 1) * Math.round(28 * mag);
    ops.push(`Shadows ${parameters.shadows > 0 ? '+' : ''}${parameters.shadows}`);
  }

  // Contrast / Pop / Flat / Dull
  if (/\b(contrast)\b/.test(text)) {
    const reduce = /\b(reduce|lower|decrease|less|soften)\b/.test(text);
    parameters.contrast = (reduce ? -1 : 1) * Math.round(22 * mag);
    ops.push(`Contrast ${parameters.contrast > 0 ? '+' : ''}${parameters.contrast}`);
  } else if (/\b(pop|dull|flat)\b/.test(text)) {
    parameters.contrast = Math.round(20 * mag);
    parameters.vibrance = Math.round(18 * mag);
    ops.push(`Contrast +${parameters.contrast}`, `Vibrance +${parameters.vibrance}`);
  }

  // Saturation / Vibrance / Richer / Less artificial
  if (/\b(black and white|monochrome|grayscale)\b/.test(text)) {
    parameters.saturation = -100;
    ops.push('Saturation -100');
  } else if (
    /\b(less artificial|natural)\b/.test(text) &&
    !/\b(skin natural|natural color|natural colors|natural sunlight|natural light|natural lighting|keep.*natural)\b/.test(text)
  ) {
    parameters.saturation = -Math.round(15 * mag);
    parameters.contrast = -Math.round(8 * mag);
    ops.push(`Saturation ${parameters.saturation}`, `Contrast ${parameters.contrast}`);
  } else if (/\b(saturat(?:e|ed|ion)?|vibran(?:t|ce)?|vivid|colorful|richer)\b/.test(text) || (/\bpop\b/.test(text) && parameters.vibrance === undefined)) {
    const reduce = /\b(reduce|desaturate|less|muted|lower)\b/.test(text);
    if (/\b(vibran|richer)\b/.test(text)) {
      parameters.vibrance = (reduce ? -1 : 1) * Math.round(26 * mag);
      ops.push(`Vibrance ${parameters.vibrance > 0 ? '+' : ''}${parameters.vibrance}`);
    } else {
      parameters.saturation = (reduce ? -1 : 1) * Math.round(22 * mag);
      ops.push(`Saturation ${parameters.saturation > 0 ? '+' : ''}${parameters.saturation}`);
    }
  }

  // Blur / Soften background / Sharpen / Vignette
  if (/\b(blur|blurred|blurry|bokeh|out of focus|soften(?: the)? background|soften)\b/.test(text) && /\b(background|blur|bokeh|out of focus)\b/.test(text)) {
    effects.blur = Math.max(2, Math.round(7 * mag));
    ops.push(`Blur ${effects.blur}px`);
  }
  if (/\b(sharpen|crisp|detail|clarity)\b/.test(text)) {
    effects.sharpen = Math.round(35 * mag);
    ops.push(`Sharpen +${effects.sharpen}`);
  }
  if (/\b(vignette)\b/.test(text)) {
    effects.vignette = -Math.round(35 * mag);
    ops.push(`Vignette ${effects.vignette}`);
  }
  if (/\b(rain|raining|rainy|drizzle|stormy|downpour)\b/.test(text)) {
    effects.rain = Math.min(100, Math.round(58 * mag));
    parameters.temperature = parameters.temperature ?? -18;
    parameters.contrast = parameters.contrast ?? -6;
    parameters.highlights = parameters.highlights ?? -12;
    parameters.saturation = parameters.saturation ?? -12;
    ops.push(`Rain Atmosphere ${effects.rain}%`);
  }

  if (ops.length > 0) {
    const hasEffects = Object.keys(effects).length > 0;
    const hasParams = Object.keys(parameters).length > 0;
    return {
      action: hasEffects && !hasParams ? 'effect' : 'adjust',
      operation: ops[0].split(' ')[0].toLowerCase(),
      region,
      regionLabel,
      parameters,
      effects: hasEffects ? effects : undefined,
      confidence: 0.9,
      requiresClarification: false,
      summary: `${ops.join(', ')} on ${regionLabel}`,
    };
  }

  // Fallback: ambiguous command -> ask clarification, never hallucinate
  return {
    action: 'clarify',
    operation: 'ambiguous',
    region,
    regionLabel,
    parameters: {},
    confidence: 0.25,
    requiresClarification: true,
    clarificationQuestion: `I understood the target "${regionLabel}", but I'm not sure which adjustment you want. Try specifying brightness, contrast, warmth, blur, directional light, or a preset like "golden hour" or "cinematic".`,
    summary: 'Clarification needed',
  };
}
