import { describe, expect, it, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from './index.js';

describe('Lumina Backend API', () => {
  const app = createApp();
  let createdId = '';

  beforeAll(() => {
    process.env.NODE_ENV = 'test';
  });

  it('returns health status', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  it('saves, lists, fetches, autosaves, and deletes a project', async () => {
    const createRes = await request(app)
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

    const listRes = await request(app).get('/api/projects');
    expect(listRes.status).toBe(200);
    expect(listRes.body.projects.some((p: { id: string }) => p.id === createdId)).toBe(true);

    const getRes = await request(app).get(`/api/projects/${createdId}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.project.name).toBe('Test Canvas');

    const autoRes = await request(app)
      .put(`/api/projects/${createdId}/autosave`)
      .send({
        name: 'Test Canvas Updated',
        width: 1200,
        height: 800,
        document: { layers: [{ id: 'l1', name: 'Background' }, { id: 'l2', name: 'Layer 1' }] },
      });
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.project.name).toBe('Test Canvas Updated');

    const delRes = await request(app).delete(`/api/projects/${createdId}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
  });

  it('processes /api/ai/inpaint with variants and rejects invalid payloads', async () => {
    const badRes = await request(app).post('/api/ai/inpaint').send({ width: 0 });
    expect(badRes.status).toBe(400);

    const w = 8;
    const h = 8;
    const rgba = Buffer.alloc(w * h * 4, 120);
    const mask = Buffer.alloc(w * h, 0);
    mask[3 * w + 3] = 255;
    mask[3 * w + 4] = 255;

    const okRes = await request(app)
      .post('/api/ai/inpaint')
      .send({
        width: w,
        height: h,
        mode: 'balanced',
        seed: 123,
        variantCount: 3,
        rgbaBase64: rgba.toString('base64'),
        maskBase64: mask.toString('base64'),
      });

    expect(okRes.status).toBe(200);
    expect(okRes.body.variants).toHaveLength(3);
    expect(okRes.body.modelUsed).toBeTruthy();
  });
});
