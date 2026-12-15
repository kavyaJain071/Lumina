import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

function measurement(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function label(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 200 ? value : null;
}

function resolution(value: unknown): { width: number; height: number } | null {
  if (!value || typeof value !== 'object') return null;
  const { width, height } = value as Record<string, unknown>;
  if (typeof width !== 'number' || typeof height !== 'number' ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}

async function appendBenchmark(path: string, record: Record<string, unknown>): Promise<boolean> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    console.warn('Could not write benchmark log.');
    return false;
  }
}

export async function logSmartRemoveBenchmark(
  path: string,
  requestedMode: unknown,
  gatewayTimeMs: number,
  data: unknown,
): Promise<void> {
  if (!data || typeof data !== 'object') return;
  const result = data as Record<string, unknown>;
  const { route } = result;
  if (route !== 'lama' && route !== 'sdxl' && route !== 'stability' && route !== 'watercolor') return;

  const record = {
    recordedAt: new Date().toISOString(),
    workflow: route === 'watercolor' ? 'restyle' : 'smart-remove',
    requestedMode: requestedMode === 'fast' || requestedMode === 'quality' ? requestedMode : 'balanced',
    route,
    device: label(result.device),
    modelUsed: label(result.modelUsed),
    modelId: label(result.modelId),
    adapterId: label(result.adapterId),
    contextMode: label(result.contextMode),
    fallbackReason: label(result.fallbackReason),
    processingTimeMs: measurement(result.processingTimeMs),
    gatewayTimeMs,
    patchResolution: resolution(result.region),
    inferenceResolution: resolution(result.inferenceResolution),
    inferenceSteps: measurement(result.inferenceSteps),
    peakVramMb: measurement(result.peakVramMb),
    energyWh: measurement(result.energyWh),
    footprintEstimate: label(result.aiFootprintEstimate),
  };

  await appendBenchmark(path, record);
}

export async function logRelightBenchmark(path: string, data: unknown): Promise<204 | 400 | 503> {
  if (!data || typeof data !== 'object') return 400;
  const input = data as Record<string, unknown>;
  const renderResolution = resolution(input.resolution);
  const processingTimeMs = measurement(input.processingTimeMs);
  const { action, executionType } = input;
  if (!renderResolution || processingTimeMs === null || (action !== 'apply' && action !== 'refine-mask') ||
      (executionType !== 'parametric' && executionType !== 'ai-assisted')) return 400;

  const written = await appendBenchmark(path, {
    recordedAt: new Date().toISOString(),
    workflow: 'relight',
    route: 'parametric',
    source: 'browser',
    device: 'cpu',
    action,
    executionType,
    processingTimeMs,
    renderResolution,
    peakVramMb: null,
    energyWh: null,
  });
  return written ? 204 : 503;
}
