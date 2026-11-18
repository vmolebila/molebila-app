import { copyFile, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { HttpError, atomicWriteJson } from './fsutil.js';
import { MAX_WORKSPACE_BYTES, validateSnapshot, type WorkspaceSnapshot } from '../shared/workspace.js';

export interface WorkspaceRead {
  snapshot: WorkspaceSnapshot | null;
  notice?: string;
}

export class WorkspaceStore {
  readonly file: string;
  constructor(file: string) {
    this.file = path.resolve(file);
  }
  get backupFile() {
    return `${this.file}.bak`;
  }

  /** Move an unusable workspace file aside (keeps a .bak copy) and report why. */
  private async quarantine(reason: string): Promise<WorkspaceRead> {
    try {
      await copyFile(this.file, this.backupFile);
      await rm(this.file, { force: true });
    } catch (e) {
      console.warn('[molebila] could not back up workspace.json', (e as Error).message);
    }
    const notice = `The saved workspace could not be restored (${reason}). Started a fresh workspace; the old file was kept as workspace.json.bak.`;
    console.warn(`[molebila] ${notice}`);
    return { snapshot: null, notice };
  }

  async read(): Promise<WorkspaceRead> {
    let size: number;
    try {
      size = (await stat(this.file)).size;
    } catch {
      return { snapshot: null };
    }
    if (size > MAX_WORKSPACE_BYTES) return this.quarantine('file larger than 5 MB');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return this.quarantine('invalid JSON');
    }
    const v = validateSnapshot(parsed);
    if (!v.ok) return this.quarantine(v.error);
    return { snapshot: v.snapshot };
  }

  private async diskRevision(): Promise<number> {
    try {
      const v = validateSnapshot(JSON.parse(await readFile(this.file, 'utf8')));
      return v.ok ? v.snapshot.revision : 0;
    } catch {
      return 0;
    }
  }

  async write(snapshot: unknown, baseRevision: unknown): Promise<{ revision: number; savedAt: number; conflict: boolean; previousRevision: number }> {
    const v = validateSnapshot(snapshot);
    if (!v.ok) throw new HttpError(400, `Invalid workspace: ${v.error}`);
    const prev = await this.diskRevision();
    const revision = prev + 1;
    const doc: WorkspaceSnapshot = { ...v.snapshot, revision };
    const text = JSON.stringify(doc);
    if (Buffer.byteLength(text) > MAX_WORKSPACE_BYTES) throw new HttpError(413, 'Workspace is larger than 5 MB and was not saved.');
    await atomicWriteJson(this.file, text);
    const conflict = typeof baseRevision === 'number' && baseRevision !== prev;
    return { revision, savedAt: doc.savedAt, conflict, previousRevision: prev };
  }

  async clear(): Promise<void> {
    await rm(this.file, { force: true });
  }
}

const h =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
      else {
        console.error('[molebila] workspace error', e);
        res.status(500).json({ error: 'Internal error while saving the workspace.' });
      }
    });
  };

export type WorkspacePort = Pick<WorkspaceStore, 'read' | 'write' | 'clear'>;
export function workspaceRouter(store: WorkspacePort): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => void res.json(await store.read())));
  r.put('/', h(async (req, res) => {
    if (!req.body || typeof req.body !== 'object' || !('snapshot' in req.body)) {
      throw new HttpError(400, 'Body must be {"snapshot": <workspace>, "baseRevision": <number>}.');
    }
    res.json({ ok: true, ...(await store.write(req.body.snapshot, req.body.baseRevision)) });
  }));
  r.delete('/', h(async (_req, res) => {
    await store.clear();
    res.status(204).end();
  }));
  return r;
}
