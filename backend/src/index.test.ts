import { describe, expect, it, beforeAll, vi } from 'vitest';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from './projectStore.js';
import request from 'supertest';
import { createApp } from './index.js';

describe('Lumina Backend API', () => {
  const app = createApp();
  const owner = request.agent(app);
  let createdId = '';

  beforeAll(() => {
    process.env.NODE_ENV = 'test';
  });

  it('returns health status', async () => {
    const res = await owner.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('rejects malformed project envelopes on save and autosave', async () => {
    for (const body of [
      { name: 'Audit', width: -1, height: 1, document: { layers: [] } },
      { name: 'Audit', width: 1, height: 1, document: 'invalid' },
    ]) {
      await owner.post('/api/projects').send(body).expect(400);
      await owner.put('/api/projects/example/autosave').send(body).expect(400);
    }
  });

  it('rejects ambiguous project ids and preserves the last save on a storage failure', async () => {
    const payload = { name: 'Audit', width: 1, height: 1, document: { layers: [] } };
    const created = await owner.post('/api/projects').send(payload).expect(201);
    const id = created.body.project.id;
    try {
      await owner.delete(`/api/projects/${id}!`).expect(400);
      await owner.post('/api/projects').send({ ...payload, id: id + '!' }).expect(400);
      const limited = new SessionStore(500);
      const first = limited.saveProject(payload);
      expect(() => limited.saveProject({ ...first, name: 'a'.repeat(600) })).toThrow(RangeError);
      expect(limited.getProject(first.id)?.name).toBe(payload.name);
      const saved = await owner.get(`/api/projects/${id}`).expect(200);
      expect(saved.body.project.name).toBe(payload.name);
    } finally {
      await owner.delete(`/api/projects/${id}`).expect(200);
    }
  });

  it('serves raster uploads using the detected type and rejects unsupported content', async () => {
    await owner.post('/api/images/upload').attach('image', Buffer.from('plain text'), 'photo.png').expect(415);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8WQAAAAASUVORK5CYII=', 'base64');
    const result = await owner.post('/api/images/upload').attach('image', png, 'photo.bin').expect(201);
    const image = await owner.get(result.body.url).expect(200).expect('Content-Type', 'image/png');
    expect(image.body).toEqual(png);
    await request.agent(app).get(result.body.url).expect(404);
    await owner.delete('/api/session').expect(204);
    await owner.get(result.body.url).expect(404);
  });

  it('saves, lists, fetches, autosaves, and deletes a project', async () => {
    const createRes = await owner
      .post('/api/projects')
      .send({
        name: 'Test Canvas',
        width: 1200,
        height: 800,
        document: { layers: [{ id: 'l1', name: 'Background' }] },
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.project.id).toBeTruthy();
    createdId = createRes.body.project.id;

    const listRes = await owner.get('/api/projects');
    expect(listRes.status).toBe(200);
    expect(listRes.body.projects.some((p: { id: string }) => p.id === createdId)).toBe(true);

    const getRes = await owner.get(`/api/projects/${createdId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.project.name).toBe('Test Canvas');

    const autoRes = await owner
      .put(`/api/projects/${createdId}/autosave`)
      .send({
        name: 'Test Canvas Updated',
        width: 1200,
        height: 800,
        document: { layers: [{ id: 'l1', name: 'Background' }, { id: 'l2', name: 'Layer 1' }] },
      });
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.project.name).toBe('Test Canvas Updated');

    const delRes = await owner.delete(`/api/projects/${createdId}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
  });

  it('isolates projects across sessions and expires abandoned data', async () => {
    const ttlMs = 100;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const isolated = createApp(ttlMs);
      const client = request.agent(isolated);
      const other = request.agent(isolated);
      const payload = { name: 'Private', width: 2, height: 2, document: { layers: [] } };
      const saved = await client.post('/api/projects').send(payload).expect(201);
      const url = '/api/projects/' + saved.body.project.id;
      await other.get(url).expect(404);
      await other.put(url + '/autosave').send(payload).expect(404);
      await other.delete(url).expect(404);
      expect((await other.get('/api/projects')).body.projects).toEqual([]);

      vi.advanceTimersByTime(ttlMs - 1);
      await client.get(url).expect(200);
      vi.advanceTimersByTime(1);
      await client.get(url).expect(200);

      vi.advanceTimersByTime(ttlMs);
      await client.get(url).expect(404);
    } finally {
      vi.useRealTimers();
    }
  });

  it('processes /api/ai/inpaint with variants and rejects invalid payloads', async () => {
    const badRes = await owner.post('/api/ai/inpaint').send({ width: 0 });
    expect(badRes.status).toBe(400);

    const w = 8;
    const h = 8;
    const rgba = Buffer.alloc(w * h * 4, 120);
    const mask = Buffer.alloc(w * h, 0);
    mask[3 * w + 3] = 255;
    mask[3 * w + 4] = 255;

    const okRes = await owner
      .post('/api/ai/inpaint')
      .send({
        width: w,
        height: h,
        mode: 'balanced',
        seed: 0,
        variantCount: 3,
        rgbaBase64: rgba.toString('base64'),
        maskBase64: mask.toString('base64'),
      });

    expect(okRes.status).toBe(200);
    expect(okRes.body.variants).toHaveLength(3);
    expect(okRes.body.variants[0].seed).toBe(0);
    await owner.post('/api/ai/inpaint').send({
      width: 2, height: 2, rgbaBase64: rgba.toString('base64'), maskBase64: mask.toString('base64'),
    }).expect(400);
    expect(okRes.body.modelUsed).toBeTruthy();
  });

  it('logs actual Smart Remove routes and keeps inpainting available if logging fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lumina-benchmark-'));
    const logPath = join(directory, 'smart-remove.jsonl');
    const payload = { mode: 'quality', imageBase64: 'image-payload', maskBase64: 'mask-payload' };
    const lama = {
      route: 'lama', device: 'cpu', modelUsed: 'LaMa', processingTimeMs: 120,
      fallbackReason: 'SDXL requires CUDA', region: { x: 4, y: 5, width: 96, height: 64 },
      patchPngBase64: 'patch-payload', aiFootprintEstimate: '~0.015 g CO2eq (Local CPU LaMa)',
    };
    const sdxl = {
      route: 'sdxl', device: 'cuda', modelUsed: 'SDXL Inpaint', processingTimeMs: 850,
      region: lama.region, patchPngBase64: lama.patchPngBase64,
      inferenceResolution: { width: 512, height: 384 }, inferenceSteps: 6,
      peakVramMb: 8200, energyWh: 0.04,
    };
    const downstream = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => Response.json(lama))
      .mockImplementationOnce(async () => Response.json(sdxl))
      .mockImplementation(async () => Response.json(lama));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', downstream);
    try {
      vi.stubEnv('LUMINA_BENCHMARK_LOG', logPath);
      const client = request(createApp());
      await client.post('/api/ai/inpaint').send(payload).expect(200, lama);
      await client.post('/api/ai/inpaint').send(payload).expect(200, sdxl);

      const log = await readFile(logPath, 'utf8');
      const [localRecord, qualityRecord] = log.trimEnd().split('\n').map((line) => JSON.parse(line));
      expect(localRecord).toMatchObject({
        workflow: 'smart-remove', requestedMode: 'quality', route: 'lama', device: 'cpu',
        fallbackReason: 'SDXL requires CUDA', processingTimeMs: 120, gatewayTimeMs: expect.any(Number),
        patchResolution: { width: 96, height: 64 }, inferenceResolution: null,
        peakVramMb: null, energyWh: null, footprintEstimate: lama.aiFootprintEstimate,
      });
      expect(qualityRecord).toMatchObject({
        route: 'sdxl', inferenceResolution: sdxl.inferenceResolution, inferenceSteps: 6,
        fallbackReason: null, peakVramMb: 8200, energyWh: 0.04,
      });
      for (const content of [payload.imageBase64, payload.maskBase64, lama.patchPngBase64]) {
        expect(log).not.toContain(content);
      }

      vi.stubEnv('LUMINA_BENCHMARK_LOG', undefined);
      await request(createApp()).post('/api/ai/inpaint').send(payload).expect(200, lama);
      expect(await readFile(logPath, 'utf8')).toBe(log);
      expect(warn).not.toHaveBeenCalled();

      vi.stubEnv('LUMINA_BENCHMARK_LOG', directory);
      await request(createApp()).post('/api/ai/inpaint').send(payload).expect(200, lama);
      expect(warn).toHaveBeenCalledWith('Could not write benchmark log.');
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(logPath, { force: true });
      await rmdir(directory);
    }
  });

  it('writes opt-in Relight timings to the local benchmark log', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lumina-benchmark-'));
    const logPath = join(directory, 'relight.jsonl');
    const sample = {
      action: 'apply', executionType: 'ai-assisted', processingTimeMs: 12.34,
      resolution: { width: 1000, height: 660 }, prompt: 'example private command',
    };
    try {
      vi.stubEnv('LUMINA_BENCHMARK_LOG', undefined);
      const disabled = request(createApp());
      await disabled.get('/api/benchmarks/status').expect(200, { enabled: false });
      await disabled.post('/api/benchmarks/relight').send(sample).expect(404);

      vi.stubEnv('LUMINA_BENCHMARK_LOG', logPath);
      const client = request(createApp());
      await client.get('/api/benchmarks/status').expect(200, { enabled: true });
      await client.post('/api/benchmarks/relight').set('Sec-Fetch-Site', 'cross-site').send(sample).expect(403);
      await client.post('/api/benchmarks/relight').send({ ...sample, processingTimeMs: -1 }).expect(400);
      await client.post('/api/benchmarks/relight').send({ ...sample, resolution: { width: 0, height: 10 } }).expect(400);
      await client.post('/api/benchmarks/relight').send(sample).expect(204);
      await client.post('/api/benchmarks/relight').send({ ...sample, action: 'refine-mask' }).expect(204);

      const log = await readFile(logPath, 'utf8');
      const [applied, refined, ...extra] = log.trimEnd().split('\n').map((line) => JSON.parse(line));
      expect(applied).toEqual({
        recordedAt: expect.any(String), workflow: 'relight', route: 'parametric', source: 'browser', device: 'cpu',
        action: 'apply', executionType: 'ai-assisted', processingTimeMs: 12.34,
        renderResolution: { width: 1000, height: 660 }, peakVramMb: null, energyWh: null,
      });
      expect(refined).toEqual({ ...applied, action: 'refine-mask', recordedAt: expect.any(String) });
      expect(extra).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await rm(logPath, { force: true });
      await rmdir(directory);
    }
  });
});
