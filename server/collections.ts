import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { isValidId, makeCollection, newId, validateCollection } from './postman.js';

type Obj = Record<string, any>;

import { HttpError } from './fsutil.js';
export { HttpError };

export class CollectionStore {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  private fileFor(id: string): string {
    if (!isValidId(id)) throw new HttpError(400, 'Invalid collection id.');
    const file = path.resolve(this.dir, `${id}.json`);
    if (path.dirname(file) !== this.dir) throw new HttpError(400, 'Invalid collection id.');
    return file;
  }

  private async atomicWrite(id: string, doc: Obj): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const file = this.fileFor(id);
    const tmp = path.join(this.dir, `.${id}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      await writeFile(tmp, JSON.stringify(doc, null, 2), 'utf8');
      await rename(tmp, file);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  async exists(id: string): Promise<boolean> {
    try {
      await readFile(this.fileFor(id));
      return true;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return false;
    }
  }

  async list(): Promise<{ collections: Obj[]; warnings: string[] }> {
    const warnings: string[] = [];
    const collections: Obj[] = [];
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return { collections, warnings };
    }
    for (const n of names.sort()) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      const id = n.slice(0, -5);
      if (!isValidId(id)) {
        warnings.push(`Skipped "${n}": file name is not a valid collection id.`);
        continue;
      }
      try {
        const parsed = JSON.parse(await readFile(path.join(this.dir, n), 'utf8'));
        const v = validateCollection(parsed);
        if (!v.ok) throw new Error(v.error);
        v.collection.info._postman_id = id;
        collections.push(v.collection);
      } catch (e) {
        const msg = `Skipped "${n}": ${(e as Error).message}`;
        console.warn(`[molebila] ${msg}`);
        warnings.push(msg);
      }
    }
    return { collections, warnings };
  }

  async get(id: string): Promise<Obj> {
    const file = this.fileFor(id);
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      throw new HttpError(404, 'Collection not found.');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(422, 'Collection file is corrupted (invalid JSON).');
    }
    const v = validateCollection(parsed);
    if (!v.ok) throw new HttpError(422, `Collection file is invalid: ${v.error}`);
    v.collection.info._postman_id = id;
    return v.collection;
  }

  async create(name: string): Promise<Obj> {
    const doc = makeCollection(name);
    await this.atomicWrite(doc.info._postman_id, doc);
    return doc;
  }

  async update(id: string, input: unknown): Promise<Obj> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Collection not found.');
    const v = validateCollection(input);
    if (!v.ok) throw new HttpError(400, v.error);
    v.collection.info._postman_id = id;
    await this.atomicWrite(id, v.collection);
    return v.collection;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Collection not found.');
    await rm(this.fileFor(id), { force: true });
  }

  /** Create or replace a collection under a given id (data import / rollback). */
  async put(id: string, input: unknown): Promise<Obj> {
    const v = validateCollection(input);
    if (!v.ok) throw new HttpError(400, v.error);
    v.collection.info._postman_id = id;
    await this.atomicWrite(id, v.collection);
    return v.collection;
  }

  async duplicate(id: string): Promise<Obj> {
    const src = await this.get(id);
    const copy = structuredClone(src);
    copy.info._postman_id = newId();
    copy.info.name = `${src.info.name} copy`;
    const reId = (items: Obj[]) =>
      items.forEach((it) => {
        it.id = newId();
        if (Array.isArray(it.item)) reId(it.item);
      });
    reId(copy.item);
    await this.atomicWrite(copy.info._postman_id, copy);
    return copy;
  }

  async import(input: unknown): Promise<Obj> {
    let data = input;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (e) {
        throw new HttpError(400, `Not valid JSON: ${(e as Error).message}`);
      }
    }
    const v = validateCollection(data);
    if (!v.ok) throw new HttpError(400, v.error);
    const doc = v.collection;
    let id = doc.info._postman_id;
    if (!isValidId(id) || (await this.exists(id))) id = newId();
    doc.info._postman_id = id;
    await this.atomicWrite(id, doc);
    return doc;
  }
}

const h =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
      else {
        console.error('[molebila] collection error', e);
        res.status(500).json({ error: 'Internal error while accessing collections.' });
      }
    });
  };

/** What the router needs. The per-user adapter implements the same surface on top of a repository. */
export type CollectionPort = Pick<CollectionStore, 'list' | 'get' | 'create' | 'update' | 'remove' | 'put' | 'duplicate' | 'import' | 'exists'>;
export function collectionsRouter(store: CollectionPort): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => void res.json(await store.list())));
  r.post('/', h(async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) throw new HttpError(400, 'Collection name is required.');
    res.status(201).json(await store.create(name.slice(0, 200)));
  }));
  r.post('/import', h(async (req, res) => {
    if (req.body === undefined || req.body?.data === undefined) throw new HttpError(400, 'Body must be {"data": <collection JSON or string>}.');
    res.status(201).json(await store.import(req.body.data));
  }));
  r.get('/:id', h(async (req, res) => void res.json(await store.get(String(req.params.id)))));
  r.put('/:id', h(async (req, res) => void res.json(await store.update(String(req.params.id), req.body))));
  r.delete('/:id', h(async (req, res) => {
    await store.remove(String(req.params.id));
    res.status(204).end();
  }));
  r.post('/:id/duplicate', h(async (req, res) => void res.status(201).json(await store.duplicate(String(req.params.id)))));
  r.get('/:id/export', h(async (req, res) => {
    const doc = await store.get(String(req.params.id));
    const safe = String(doc.info.name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'collection';
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}.postman_collection.json"`);
    res.send(JSON.stringify(doc, null, 2));
  }));
  return r;
}
