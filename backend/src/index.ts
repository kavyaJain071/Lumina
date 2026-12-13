import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { processInpaintRequest } from './inpaintEngine.js';
import { SessionStore, isProjectId } from './projectStore.js';
import { logRelightBenchmark, logSmartRemoveBenchmark } from './benchmarkLog.js';

function validProjectDimensions(width: unknown, height: unknown) {
  return typeof width === 'number' && Number.isSafeInteger(width) && width > 0
    && typeof height === 'number' && Number.isSafeInteger(height) && height > 0;
}

export function createApp(sessionTtlMs = 30 * 60_000) {
  const app = express();
  const benchmarkLogPath = process.env.LUMINA_BENCHMARK_LOG;

  app.use(cors());
  app.get('/api/benchmarks/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ enabled: Boolean(benchmarkLogPath) });
  });
  app.post('/api/benchmarks/relight', express.json({ limit: '2kb' }), async (req, res) => {
    if (req.headers['sec-fetch-site'] === 'cross-site') { res.sendStatus(403); return; }
    if (!benchmarkLogPath) { res.sendStatus(404); return; }
    res.sendStatus(await logRelightBenchmark(benchmarkLogPath, req.body));
  });
  app.param('id', (_req, res, next, id) => {
    if (isProjectId(id)) next();
    else res.status(400).json({ error: 'Invalid project identifier' });
  });
  app.use(express.json({ limit: '50mb' }));
  const sessions = new Map<string, { store: SessionStore; timer: NodeJS.Timeout }>();
  app.use(['/api/projects', '/api/images', '/uploads', '/api/session'], (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.headers['sec-fetch-site'] === 'cross-site') {
      res.sendStatus(403);
      return;
    }
    const cookie = /(?:^|;\s*)lumina_session=([a-f0-9-]+)(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
    let session = cookie ? sessions.get(cookie) : undefined;
    if (!session) {
      // Reads from a new or expired session need no retained storage.
      if (req.method !== 'POST') {
        res.locals.store = new SessionStore();
        next();
        return;
      }
      if (sessions.size >= 128) { res.sendStatus(503); return; }
      const id = uuidv4();
      session = { store: new SessionStore(), timer: setTimeout(() => sessions.delete(id), sessionTtlMs).unref() };
      sessions.set(id, session);
      res.cookie('lumina_session', id, { httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/' });
      res.locals.sessionId = id;
    } else {
      session.timer.refresh();
      res.locals.sessionId = cookie;
    }
    res.locals.store = session.store;
    next();
  });

  app.delete('/api/session', (_req, res) => {
    const id = res.locals.sessionId;
    clearTimeout(sessions.get(id)?.timer);
    sessions.delete(id);
    res.clearCookie('lumina_session', { path: '/' }).sendStatus(204);
  });

  app.get('/uploads/:filename', (req, res) => {
    const bytes = (res.locals.store as SessionStore).uploads.get(req.params.filename);
    if (!bytes) { res.sendStatus(404); return; }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type(req.params.filename.split('.').pop()!).send(bytes);
  });

  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'lumina-photo-editor-backend', timestamp: new Date().toISOString() });
  });

  app.get('/api/projects', async (_req, res) => {
    try {
      const projects = (res.locals.store as SessionStore).listProjects();
      res.json({ projects });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list projects', details: String(err) });
    }
  });

  app.get('/api/projects/:id', async (req, res) => {
    const project = (res.locals.store as SessionStore).getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ project });
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const { id, name, width, height, document } = req.body ?? {};
      if (id !== undefined && !isProjectId(id)) {
        res.status(400).json({ error: 'Invalid project identifier' });
        return;
      }
      if (typeof name !== 'string' || !name.trim() || !validProjectDimensions(width, height) || !Array.isArray(document?.layers)) {
        res.status(400).json({ error: 'Missing required project fields (name, width, height, document)' });
        return;
      }
      const saved = (res.locals.store as SessionStore).saveProject({ id, name, width, height, document });
      res.status(201).json({ project: saved });
    } catch (err) {
      res.status(err instanceof RangeError ? 413 : 500).json({ error: 'Failed to save project', details: String(err) });
    }
  });

  app.put('/api/projects/:id/autosave', async (req, res) => {
    try {
      const { name, width, height, document } = req.body ?? {};
      if ((name != null && typeof name !== 'string') || !validProjectDimensions(width, height) || !Array.isArray(document?.layers)) {
        res.status(400).json({ error: 'Missing required autosave fields (width, height, document)' });
        return;
      }
      const store = res.locals.store as SessionStore;
      if (!store.getProject(req.params.id)) {
        res.status(404).json({ error: 'Session project not found' });
        return;
      }
      const saved = store.saveProject({
        id: req.params.id,
        name: name || 'Autosaved Project',
        width,
        height,
        document,
      });
      res.json({ project: saved, autosavedAt: saved.updatedAt });
    } catch (err) {
      res.status(err instanceof RangeError ? 413 : 500).json({ error: 'Failed to autosave project', details: String(err) });
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    const deleted = (res.locals.store as SessionStore).deleteProject(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ deleted: true, id: req.params.id });
  });

  app.post('/api/images/upload', upload.single('image'), async (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'No image file provided' });
      return;
    }
    try {
      const header = req.file.buffer.subarray(0, 12);
      let extension: string;
      if (header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) extension = 'png';
      else if (header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) extension = 'jpeg';
      else if (header.toString('latin1', 0, 4) === 'RIFF' && header.toString('latin1', 8, 12) === 'WEBP') extension = 'webp';
      else {
        res.status(415).json({ error: 'Expected PNG, JPEG, or WebP image' });
        return;
      }
      const filename = `${uuidv4()}.${extension}`;
      (res.locals.store as SessionStore).saveUpload(filename, req.file.buffer);
      res.status(201).json({
        filename,
        originalName: req.file.originalname,
        size: req.file.size,
        mimetype: `image/${extension}`,
        url: `/uploads/${filename}`,
      });
    } catch (err) {
      res.status(err instanceof RangeError ? 413 : 500).json({ error: 'Failed to store upload' });
    }
  });

  const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://localhost:8000';

  app.get('/api/ai/health', async (_req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/health`, { signal: AbortSignal.timeout(8000) });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({
        status: 'unavailable',
        error: 'Python AI service (SAM + LaMa) is not running',
        details: String(err),
      });
    }
  });

  app.get('/api/ai/slm/status', async (_req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/slm/status`, { signal: AbortSignal.timeout(8000) });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.json({ enabled: false, loaded: false, fallbackActive: true, details: String(err) });
    }
  });

  app.get('/api/ai/vision/status', async (_req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/vision/status`, { signal: AbortSignal.timeout(8000) });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.json({ externalVisionEnabled: false, externalVisionConfigured: false, active: false, provider: 'local-opencv', details: String(err) });
    }
  });

  app.get('/api/ai/providers/status', async (_req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/providers/status`, { signal: AbortSignal.timeout(8000) });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({ error: 'Provider status unavailable', details: String(err) });
    }
  });

  app.post('/api/ai/providers/mode', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/providers/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(8000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({ error: 'Failed to update AI provider mode', details: String(err) });
    }
  });

  app.post('/api/ai/parse-intent', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/parse-intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(95000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.json({ usedSlm: false, fallbackRequired: true, reason: String(err) });
    }
  });

  app.post('/api/ai/analyze-image', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/analyze-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(35000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({
        error: 'Visual understanding service is unavailable',
        details: String(err),
      });
    }
  });

  app.post('/api/ai/segment', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/segment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(180000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({
        error: 'Python AI segmentation service (SAM) is unavailable',
        details: String(err),
      });
    }
  });

  app.post('/api/ai/locate', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/locate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(180000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.status(503).json({
        error: 'The AI service that finds objects is unavailable',
        details: String(err),
      });
    }
  });

  app.post('/api/ai/inpaint', async (req, res) => {
    // Full-image requests use the Python inpainting service.
    if (req.body?.imageBase64 && req.body?.maskBase64) {
      const startedAt = performance.now();
      try {
        const r = await fetch(`${AI_SERVICE_URL}/inpaint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
          signal: AbortSignal.timeout(180000),
        });
        const data = await r.json();
        if (benchmarkLogPath && r.ok) {
          await logSmartRemoveBenchmark(benchmarkLogPath, req.body.mode, Math.round(performance.now() - startedAt), data);
        }
        res.status(r.status).json(data);
        return;
      } catch (err) {
        res.status(503).json({
          error: 'Python AI inpainting service is unavailable. Start ai-service on port 8000.',
          details: String(err),
        });
        return;
      }
    }

    // Legacy unit-test / raw-buffer fallback path
    try {
      const { width, height, mode, seed, variantCount, rgbaBase64, maskBase64 } = req.body ?? {};
      if (
        !validProjectDimensions(width, height) ||
        typeof rgbaBase64 !== 'string' ||
        typeof maskBase64 !== 'string' ||
        Buffer.byteLength(rgbaBase64, 'base64') !== width * height * 4 ||
        Buffer.byteLength(maskBase64, 'base64') !== width * height
      ) {
        res.status(400).json({ error: 'Invalid inpaint payload' });
        return;
      }
      const result = await processInpaintRequest({
        width,
        height,
        mode: mode || 'balanced',
        seed: typeof seed === 'number' ? seed : 42,
        variantCount: typeof variantCount === 'number' ? variantCount : 1,
        rgbaBase64,
        maskBase64,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: 'Inpainting failed', details: String(err) });
    }
  });

  return app;
}

if (process.env.NODE_ENV !== 'test') {
  const port = Number(process.env.PORT) || 4000;
  const app = createApp();
  app.listen(port, () => {
    console.log(`Lumina Photo Editor backend listening on http://localhost:${port}`);
  });
}
