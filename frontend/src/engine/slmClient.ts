import { CONVERSATIONAL_PRESETS, formatRegionLabel } from './intentParser';
import { isPluralName } from './objectWords';
import { ConversationalOperationPlan, PlannedOperationItem } from './operationPlanner';
import {
  AiEditOperation,
  BasicAdjustments,
  LightDirection,
  RegionSpec,
  SemanticTarget,
  SpatialTarget,
} from './types';

export interface SlmStatus {
  enabled: boolean;
  loaded: boolean;
  provider?: string;
  modelId?: string;
  device?: string;
  license?: string;
  fallbackActive: boolean;
}

export type AiBillingMode = 'local_only' | 'free_cloud' | 'advanced_cloud';

export interface ProviderStatusResponse {
  remoteGpu?: boolean;
  /** Cloud provider that would read a request the rules cannot, if any. */
  textReader?: string | null;
  /** True when photos are also sent out to be described. */
  cloudVision?: boolean;
  mode: AiBillingMode;
  quotaDateUtc: string;
  resetSchedule: string;
  lastExecution: {
    provider: string;
    modelId: string;
    executionScope: string;
    fallbackUsed: boolean;
  };
  providers: Record<
    string,
    {
      name: string;
      modelId?: string;
      freeTier: boolean;
      configured: boolean;
      capabilities: string[];
      requestsToday?: number;
      dailyLimit?: number;
      remainingEstimate?: number;
      neuronsToday?: number;
      dailyNeuronLimit?: number;
      remainingNeurons?: number;
      creditsRemainingEstimate?: number;
      lastError?: string | null;
    }
  >;
}

export async function fetchProvidersStatus(): Promise<ProviderStatusResponse | null> {
  try {
    const res = await fetch('/api/ai/providers/status');
    if (!res.ok) return null;
    return (await res.json()) as ProviderStatusResponse;
  } catch {
    return null;
  }
}

export async function setAiProviderMode(mode: AiBillingMode): Promise<ProviderStatusResponse | null> {
  try {
    const res = await fetch('/api/ai/providers/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    if (!res.ok) return null;
    return (await res.json()) as ProviderStatusResponse;
  } catch {
    return null;
  }
}

export async function fetchSlmStatus(): Promise<SlmStatus> {
  try {
    const res = await fetch('/api/ai/slm/status');
    if (!res.ok) return { enabled: false, loaded: false, fallbackActive: true };
    return (await res.json()) as SlmStatus;
  } catch {
    return { enabled: false, loaded: false, fallbackActive: true };
  }
}

const SPATIAL_TARGETS: readonly string[] = [
  'left_half', 'right_half', 'top_half', 'bottom_half', 'center',
  'top_left', 'top_right', 'bottom_left', 'bottom_right',
  'left_third', 'center_third', 'right_third', 'top_third', 'middle_third', 'bottom_third',
] satisfies SpatialTarget[];

function mapStringToRegion(
  regionStr: string,
  excludeStr?: string | null,
  spatialStr?: string | null,
  targetStr?: string | null
): RegionSpec {
  const r = regionStr.toLowerCase();
  const named = targetStr?.toLowerCase().trim();
  let base: RegionSpec;
  if (named) {
    base = { type: 'object', query: named, ...(isPluralName(named.split(' ').pop()!) && { plural: true }) };
  } else if (r === 'current_selection') {
    base = { type: 'global', target: 'current_selection' };
  } else if (['sky', 'subject', 'background', 'person', 'face', 'foreground'].includes(r)) {
    base = { type: 'semantic', target: r as SemanticTarget };
  } else if (SPATIAL_TARGETS.includes(r)) {
    base = { type: 'spatial', target: r as SpatialTarget };
  } else {
    base = { type: 'global', target: 'entire_image' };
  }

  // "Left half of the sky" arrives as region "sky" narrowed by spatial "left_half".
  const s = spatialStr?.toLowerCase();
  if (s && SPATIAL_TARGETS.includes(s) && base.type !== 'spatial') {
    const spatial: RegionSpec = { type: 'spatial', target: s as SpatialTarget };
    base =
      base.type === 'global' && base.target === 'entire_image'
        ? spatial
        : { type: 'combined', op: 'intersect', left: base, right: spatial };
  }

  if (excludeStr && ['sky', 'subject', 'background', 'person', 'face'].includes(excludeStr.toLowerCase())) {
    return {
      type: 'combined',
      op: 'exclude',
      left: base,
      right: { type: 'semantic', target: excludeStr.toLowerCase() as SemanticTarget },
    };
  }
  return base;
}

const ADJUSTMENT_KEYS: (keyof BasicAdjustments)[] = [
  'exposure', 'brightness', 'contrast', 'highlights', 'shadows',
  'temperature', 'tint', 'saturation', 'vibrance',
];
const EFFECT_KEYS = ['blur', 'sharpen', 'vignette', 'rain'] as const;
const LIGHT_DIRECTIONS: readonly string[] = [
  'top_left', 'top', 'top_right', 'left', 'right', 'bottom_left', 'bottom', 'bottom_right',
] satisfies LightDirection[];

interface ModelOperation {
  operationType?: string;
  region?: string;
  target?: string | null;
  spatial?: string | null;
  exclude?: string | null;
  parameters?: Record<string, unknown>;
  prompt?: string | null;
  preset?: string | null;
  lightDirection?: string | null;
  label?: string;
}

function toPlannedOperation(op: ModelOperation): PlannedOperationItem | null {
  const type = String(op.operationType || 'adjust');
  const region = mapStringToRegion(op.region || 'entire_image', op.exclude, op.spatial, op.target);
  const regionLabel = formatRegionLabel(region);
  const base = { operationType: type, region, regionLabel, parameters: {} as Partial<BasicAdjustments> };

  if (type === 'remove') {
    if (region.type === 'global') return null;
    return { ...base, operationType: 'smart_remove', label: `Remove ${regionLabel}`, isRemoval: true };
  }
  if (type === 'replace' || type === 'add' || type === 'restyle') {
    const prompt = op.prompt?.trim();
    if (!prompt || (type === 'replace' && region.type === 'global')) return null;
    const where: RegionSpec =
      type === 'add'
        ? { type: 'global', target: 'current_selection' }
        : type === 'restyle'
          ? { type: 'global', target: 'entire_image' }
          : region;
    const label = type === 'add' ? `Add ${prompt}` : type === 'replace' ? `Replace ${regionLabel}` : 'Restyle Entire Image';
    return {
      ...base,
      operationType: 'generate',
      region: where,
      regionLabel: formatRegionLabel(where),
      label,
      generative: { kind: type, prompt },
    };
  }

  // Settings the model chose for this request win over a preset it also named,
  // which can pull the other way ("overcast" is cool, the request may be warm).
  const ownSettings = [...ADJUSTMENT_KEYS, ...EFFECT_KEYS].some((key) => {
    const value = op.parameters?.[key];
    return typeof value === 'number' && Math.abs(value) > 1e-6;
  });
  const preset = op.preset && !ownSettings ? CONVERSATIONAL_PRESETS[op.preset] : undefined;
  if (preset) {
    return {
      ...base,
      operationType: `preset:${preset.label}`,
      label: `Apply ${preset.label} to ${regionLabel}`,
      parameters: { ...preset.adjustments },
      lighting: preset.lighting ? { ...preset.lighting } : undefined,
      effects: preset.effects ? { ...preset.effects } : undefined,
      presetName: preset.label,
    };
  }

  const raw = op.parameters ?? {};
  for (const key of ADJUSTMENT_KEYS) {
    const value = raw[key];
    if (typeof value === 'number' && Math.abs(value) > 1e-6) base.parameters[key] = value;
  }
  const effects = Object.fromEntries(
    EFFECT_KEYS.filter((key) => typeof raw[key] === 'number' && raw[key] !== 0).map((key) => [key, raw[key] as number])
  );
  const direction = op.lightDirection && LIGHT_DIRECTIONS.includes(op.lightDirection) ? op.lightDirection : null;
  const lighting = direction
    ? { direction: direction as LightDirection, intensity: 0.35, softness: 0.8, warmth: 20, falloff: 1 }
    : undefined;
  const hasEffects = Object.keys(effects).length > 0;
  if (Object.keys(base.parameters).length === 0 && !hasEffects && !lighting) return null;
  return {
    ...base,
    label: String(op.label || `${type} on ${regionLabel}`),
    effects: hasEffects ? effects : undefined,
    lighting,
  };
}

/**
 * Attempts structured intent parsing via the backend SLM endpoint.
 * Returns null if SLM is disabled, unavailable, timed out, or fails validation,
 * allowing callers to fall back truthfully to the deterministic rule planner.
 */
export async function tryParseWithSlm(
  command: string,
  signal?: AbortSignal,
  visualContext?: unknown,
  previousEdits: AiEditOperation[] = []
): Promise<{ plan: ConversationalOperationPlan; modelId: string } | null> {
  try {
    const history = previousEdits.slice(-3).map((edit) => ({
      command: edit.conversational?.rawCommand ?? edit.prompt ?? '',
      result: edit.conversational?.interpretedSummary ?? edit.operationName,
    }));
    const res = await fetch('/api/ai/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ command, visualContext: visualContext ?? undefined, history }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.usedSlm || !data.plan?.operations?.length) return null;

    const operations = (data.plan.operations as ModelOperation[])
      .map(toPlannedOperation)
      .filter((op): op is PlannedOperationItem => op !== null);
    if (operations.length === 0) return null;
    return {
      modelId: String(data.modelId || 'SLM'),
      plan: {
        action: 'plan',
        rawCommand: command,
        summary: String(data.plan.summary || operations.map((o) => o.label).join(' • ')),
        operations,
      },
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    return null;
  }
}
