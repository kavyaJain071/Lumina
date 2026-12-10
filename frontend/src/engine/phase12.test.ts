import { describe, expect, it, vi } from 'vitest';
import { fetchProvidersStatus, setAiProviderMode } from './slmClient';

describe('Phase 12: Cloud Provider Status, Quota & Billing Mode Client', () => {
  it('fetches provider status & switches billing/privacy mode cleanly', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          mode: 'free_cloud',
          quotaDateUtc: '2026-12-08',
          resetSchedule: '00:00 UTC',
          lastExecution: { provider: 'local', modelId: 'local-stack', executionScope: 'local', fallbackUsed: false },
          providers: {
            gemini: { name: 'Gemini', modelId: 'gemini-3.5-flash-lite', freeTier: true, configured: false, capabilities: ['vision', 'reasoning'] },
            cloudflare: { name: 'Cloudflare', freeTier: true, configured: false, capabilities: ['text_to_image'] },
            stability: { name: 'Stability', freeTier: false, configured: false, capabilities: ['inpaint'], creditsRemainingEstimate: 25 },
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          mode: 'local_only',
          quotaDateUtc: '2026-12-08',
          resetSchedule: '00:00 UTC',
          lastExecution: { provider: 'local', modelId: 'local-stack', executionScope: 'local', fallbackUsed: false },
          providers: {},
        }),
      }) as unknown as typeof fetch;

    const status = await fetchProvidersStatus();
    expect(status).not.toBeNull();
    expect(status!.mode).toBe('free_cloud');
    expect(status!.providers.gemini.modelId).toBe('gemini-3.5-flash-lite');
    expect(status!.providers.stability.freeTier).toBe(false);

    const updated = await setAiProviderMode('local_only');
    expect(updated?.mode).toBe('local_only');

    globalThis.fetch = origFetch;
  });

  it('returns null gracefully when provider status endpoint is unreachable', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down')) as unknown as typeof fetch;
    expect(await fetchProvidersStatus()).toBeNull();
    expect(await setAiProviderMode('free_cloud')).toBeNull();
    globalThis.fetch = origFetch;
  });
});
