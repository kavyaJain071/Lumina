import fs from 'node:fs/promises';
import path from 'node:path';
import { v4 as uuidv4 } from 'uuid';
import { PROJECTS_DIR } from './config.js';

export interface ProjectSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  updatedAt: string;
  createdAt: string;
  layerCount: number;
}

export interface ProjectPayload {
  id?: string;
  name: string;
  width: number;
  height: number;
  document: unknown;
}

export interface StoredProject extends ProjectPayload {
  id: string;
  createdAt: string;
  updatedAt: string;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

function projectPath(id: string): string {
  return path.join(PROJECTS_DIR, `${sanitizeId(id)}.json`);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  const files = await fs.readdir(PROJECTS_DIR);
  const summaries: ProjectSummary[] = [];

  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = await fs.readFile(path.join(PROJECTS_DIR, file), 'utf-8');
      const parsed = JSON.parse(raw) as StoredProject;
      const doc = parsed.document as { layers?: unknown[] } | undefined;
      summaries.push({
        id: parsed.id,
        name: parsed.name,
        width: parsed.width,
        height: parsed.height,
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
        layerCount: Array.isArray(doc?.layers) ? doc.layers.length : 0,
      });
    } catch {
      // Skip malformed project files
    }
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function getProject(id: string): Promise<StoredProject | null> {
  try {
    const raw = await fs.readFile(projectPath(id), 'utf-8');
    return JSON.parse(raw) as StoredProject;
  } catch {
    return null;
  }
}

export async function saveProject(payload: ProjectPayload): Promise<StoredProject> {
  const now = new Date().toISOString();
  const id = payload.id ? sanitizeId(payload.id) : uuidv4();
  const existing = await getProject(id);

  const stored: StoredProject = {
    id,
    name: payload.name || 'Untitled Project',
    width: payload.width,
    height: payload.height,
    document: payload.document,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  await fs.writeFile(projectPath(id), JSON.stringify(stored, null, 2), 'utf-8');
  return stored;
}

export async function deleteProject(id: string): Promise<boolean> {
  try {
    await fs.unlink(projectPath(id));
    return true;
  } catch {
    return false;
  }
}
