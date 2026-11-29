import express from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { ensureStorageDirs, UPLOADS_DIR } from './config.js';
import { processInpaintRequest } from './inpaintEngine.js';
import { deleteProject, getProject, listProjects, saveProject } from './projectStore.js';

ensureStorageDirs();

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '50mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR));

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname) || '.png';
      cb(null, `${uuidv4()}${ext}`);
    },
  });

  const upload = multer({
    storage,
    limits: { fileSize: 50 * 1024 * 1024 },
  });

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'lumina-photo-editor-backend', timestamp: new Date().toISOString() });
  });

  app.get('/api/projects', async (_req, res) => {
    try {
      const projects = await listProjects();
      res.json({ projects });
    } catch (err) {
      res.status(500).json({ error: 'Failed to list projects', details: String(err) });
    }
  });

  app.get('/api/projects/:id', async (req, res) => {
    const project = await getProject(req.params.id);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ project });
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const { id, name, width, height, document } = req.body ?? {};
      if (!name || typeof width !== 'number' || typeof height !== 'number' || !document) {
        res.status(400).json({ error: 'Missing required project fields (name, width, height, document)' });
        return;
      }
      const saved = await saveProject({ id, name, width, height, document });
      res.status(201).json({ project: saved });
    } catch (err) {
      res.status(500).json({ error: 'Failed to save project', details: String(err) });
    }
  });

  app.put('/api/projects/:id/autosave', async (req, res) => {
    try {
      const { name, width, height, document } = req.body ?? {};
      if (typeof width !== 'number' || typeof height !== 'number' || !document) {
        res.status(400).json({ error: 'Missing required autosave fields (width, height, document)' });
        return;
      }
      const saved = await saveProject({
        id: req.params.id,
        name: name || 'Autosaved Project',
        width,
        height,
        document,
      });
      res.json({ project: saved, autosavedAt: saved.updatedAt });
    } catch (err) {
      res.status(500).json({ error: 'Failed to autosave project', details: String(err) });
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    const deleted = await deleteProject(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ deleted: true, id: req.params.id });
  });

  app.post('/api/images/upload', upload.single('image'), (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'No image file provided' });
      return;
    }
    res.status(201).json({
      filename: req.file.filename,
      originalName: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
      url: `/uploads/${req.file.filename}`,
    });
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

  app.post('/api/ai/parse-intent', async (req, res) => {
    try {
      const r = await fetch(`${AI_SERVICE_URL}/parse-intent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(65000),
      });
      const data = await r.json();
      res.status(r.status).json(data);
    } catch (err) {
      res.json({ usedSlm: false, fallbackRequired: true, reason: String(err) });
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

  app.post('/api/ai/inpaint', async (req, res) => {
    // If caller sends full imageBase64 + maskBase64 (PNG), forward to real Python LaMa service
    if (req.body?.imageBase64 && req.body?.maskBase64) {
      try {
        const r = await fetch(`${AI_SERVICE_URL}/inpaint`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body),
          signal: AbortSignal.timeout(180000),
        });
        const data = await r.json();
        res.status(r.status).json(data);
        return;
      } catch (err) {
        res.status(503).json({
          error: 'Python AI inpainting service (LaMa) is unavailable. Start ai-service on port 8000.',
          details: String(err),
        });
        return;
      }
    }

    // Legacy unit-test / raw-buffer fallback path
    try {
      const { width, height, mode, seed, variantCount, rgbaBase64, maskBase64 } = req.body ?? {};
      if (
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        width <= 0 ||
        height <= 0 ||
        !rgbaBase64 ||
        !maskBase64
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
