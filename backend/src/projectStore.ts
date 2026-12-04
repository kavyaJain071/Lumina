import { randomUUID } from 'node:crypto';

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

export function isProjectId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id);
}

export class SessionStore {
  private projects = new Map<string, { project: StoredProject; bytes: number }>();
  readonly uploads = new Map<string, Buffer>();
  private bytes = 0;

  constructor(private readonly limit = 128 * 1024 * 1024) {}

  listProjects(): ProjectSummary[] {
    return Array.from(this.projects.values(), ({ project }) => {
      const { document, ...summary } = project;
      return { ...summary, layerCount: (document as { layers: unknown[] }).layers.length };
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(id: string) { return this.projects.get(id)?.project; }

  saveProject(payload: ProjectPayload) {
    const id = payload.id ?? randomUUID();
    const existing = this.projects.get(id);
    const now = new Date().toISOString();
    const project = { ...payload, id, createdAt: existing?.project.createdAt ?? now, updatedAt: now };
    const bytes = Buffer.byteLength(JSON.stringify(project));
    const total = this.bytes - (existing?.bytes ?? 0) + bytes;
    if (total > this.limit) throw new RangeError('Session storage is full');
    this.projects.set(id, { project, bytes });
    this.bytes = total;
    return project;
  }

  deleteProject(id: string) {
    const entry = this.projects.get(id);
    if (!entry) return false;
    this.bytes -= entry.bytes;
    return this.projects.delete(id);
  }

  saveUpload(filename: string, bytes: Buffer) {
    if (this.bytes + bytes.length > this.limit) throw new RangeError('Session storage is full');
    this.uploads.set(filename, bytes);
    this.bytes += bytes.length;
  }
}
