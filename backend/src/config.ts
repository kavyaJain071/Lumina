import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const STORAGE_DIR = process.env.STORAGE_DIR || path.resolve(__dirname, '../storage');
export const PROJECTS_DIR = path.join(STORAGE_DIR, 'projects');
export const UPLOADS_DIR = path.join(STORAGE_DIR, 'uploads');

export function ensureStorageDirs(): void {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}
