import { formatRegionLabel } from './intentParser';
import { ConversationalOperationPlan, PlannedOperationItem } from './operationPlanner';
import { BasicAdjustments, RegionSpec, SemanticTarget, SpatialTarget } from './types';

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

function mapStringToRegion(regionStr: string, excludeStr?: string | null, spatialStr?: string | null): RegionSpec {
  const r = regionStr.toLowerCase();
  let base: RegionSpec;
  if (r === 'current_selection') {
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

/**
 * Attempts structured intent parsing via the backend SLM endpoint.
 * Returns null if SLM is disabled, unavailable, timed out, or fails validation,
 * allowing callers to fall back truthfully to the deterministic rule planner.
 */
export async function tryParseWithSlm(
  command: string,
  signal?: AbortSignal,
  visualContext?: unknown
): Promise<{ plan: ConversationalOperationPlan; modelId: string } | null> {
  try {
    const res = await fetch('/api/ai/parse-intent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({ command, visualContext: visualContext ?? undefined }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.usedSlm || !data.plan?.operations?.length) {
      return null;
    }

    const operations: PlannedOperationItem[] = [];
    for (const op of data.plan.operations) {
      const region = mapStringToRegion(op.region || 'entire_image', op.exclude, op.spatial);
      const params: Partial<BasicAdjustments> = {};
      const rawParams = op.parameters || {};
      const allowedAdjKeys: (keyof BasicAdjustments)[] = [
        'exposure',
        'brightness',
        'contrast',
        'highlights',
        'shadows',
        'temperature',
        'tint',
        'saturation',
        'vibrance',
      ];
      for (const k of allowedAdjKeys) {
        if (typeof rawParams[k] === 'number') {
          params[k] = rawParams[k];
        }
      }
      const effects =
        typeof rawParams.blur === 'number' ||
        typeof rawParams.sharpen === 'number' ||
        typeof rawParams.vignette === 'number' ||
        typeof rawParams.rain === 'number'
          ? {
              blur: typeof rawParams.blur === 'number' ? rawParams.blur : undefined,
              sharpen: typeof rawParams.sharpen === 'number' ? rawParams.sharpen : undefined,
              vignette: typeof rawParams.vignette === 'number' ? rawParams.vignette : undefined,
              rain: typeof rawParams.rain === 'number' ? rawParams.rain : undefined,
            }
          : undefined;

      const hasAdj = Object.values(params).some((v) => typeof v === 'number' && Math.abs(v) > 1e-6);
      const hasEffect =
        effects &&
        Object.values(effects).some((v) => typeof v === 'number' && Math.abs(v) > 1e-6);
      if (!hasAdj && !hasEffect) {
        continue;
      }

      operations.push({
        operationType: String(op.operationType || 'adjust'),
        label: String(op.label || `${op.operationType} on ${formatRegionLabel(region)}`),
        region,
        regionLabel: formatRegionLabel(region),
        parameters: params,
        effects,
      });
    }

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
  } catch {
    return null;
  }
}
