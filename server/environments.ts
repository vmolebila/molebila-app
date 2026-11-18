import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { HttpError, atomicWriteJson, isValidId, safeJsonFile } from './fsutil.js';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const GLOBALS_ID = 'globals';
const MAX_VALUES = 5000;

export type EnvValidation = { ok: true; env: Obj } | { ok: false; error: string };

/**
 * Validate a Postman Environment (or Globals) document. Unknown fields are preserved.
 * Each value is normalised to {key, value(string), type: default|secret|<other>, enabled}.
 */
export function validateEnvironment(input: unknown, opts: { requireName?: boolean } = {}): EnvValidation {
  const requireName = opts.requireName ?? true;
  if (!isObj(input)) return { ok: false, error: 'The file is not a JSON object. A Postman environment must be a JSON object.' };
  if (isObj(input.info) && Array.isArray(input.item)) {
    return { ok: false, error: 'This looks like a Postman collection, not an environment. Import it from the Collections sidebar instead.' };
  }
  if (requireName && (typeof input.name !== 'string' || !input.name.trim())) return { ok: false, error: 'Environment "name" is missing or empty.' };
  if (!Array.isArray(input.values)) return { ok: false, error: 'Environment "values" must be an array of {key, value} entries.' };
  if (input.values.length > MAX_VALUES) return { ok: false, error: 'Environment has too many variables.' };
  const scope = input._postman_variable_scope;
  if (scope !== undefined && scope !== 'environment' && scope !== 'globals') {
    return { ok: false, error: `Unsupported "_postman_variable_scope" "${String(scope)}". Expected "environment" or "globals".` };
  }
  const values: Obj[] = [];
  for (let i = 0; i < input.values.length; i++) {
    const v = input.values[i];
    if (!isObj(v)) return { ok: false, error: `Variable #${i + 1} is not an object.` };
    if (typeof v.key !== 'string') return { ok: false, error: `Variable #${i + 1} has no string "key".` };
    let value: unknown = v.value;
    if (value === undefined || value === null) value = '';
    else if (typeof value === 'object') value = JSON.stringify(value);
    else value = String(value);
    const type = v.type === 'secret' ? 'secret' : v.type === undefined || v.type === 'text' ? 'default' : v.type;
    values.push({ ...v, key: v.key, value, type, enabled: v.enabled !== false });
  }
  return { ok: true, env: { ...structuredClone(input), values } };
}

export class EnvironmentStore {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  private file(id: string): string {
    if (id === GLOBALS_ID) throw new HttpError(400, 'Invalid environment id.');
    try {
      return safeJsonFile(this.dir, id);
    } catch {
      throw new HttpError(400, 'Invalid environment id.');
    }
  }
  private get globalsFile() {
    return path.join(this.dir, `${GLOBALS_ID}.json`);
  }

  private async read(file: string): Promise<Obj | null> {
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(422, 'Environment file is corrupted (invalid JSON).');
    }
    const v = validateEnvironment(parsed, { requireName: false });
    if (!v.ok) throw new HttpError(422, `Environment file is invalid: ${v.error}`);
    return v.env;
  }

  async list(): Promise<{ environments: Obj[]; warnings: string[] }> {
    const environments: Obj[] = [];
    const warnings: string[] = [];
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      return { environments, warnings };
    }
    for (const n of names.sort()) {
      if (!n.endsWith('.json') || n.startsWith('.')) continue;
      const id = n.slice(0, -5);
      if (id === GLOBALS_ID) continue;
      if (!isValidId(id)) {
        warnings.push(`Skipped environment "${n}": file name is not a valid id.`);
        continue;
      }
      try {
        const env = await this.read(path.join(this.dir, n));
        if (!env) continue;
        if (typeof env.name !== 'string' || !env.name.trim()) throw new Error('missing name');
        env.id = id;
        env._postman_variable_scope = 'environment';
        environments.push(env);
      } catch (e) {
        const msg = `Skipped environment "${n}": ${(e as Error).message}`;
        console.warn(`[molebila] ${msg}`);
        warnings.push(msg);
      }
    }
    environments.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { environments, warnings };
  }

  async exists(id: string): Promise<boolean> {
    try {
      await readFile(this.file(id));
      return true;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      return false;
    }
  }

  async get(id: string): Promise<Obj> {
    const env = await this.read(this.file(id));
    if (!env) throw new HttpError(404, 'Environment not found.');
    env.id = id;
    env._postman_variable_scope = 'environment';
    return env;
  }

  /** Returns null when the id is empty/unknown/invalid (used by the proxy: never throws). */
  async tryGet(id: unknown): Promise<Obj | null> {
    if (typeof id !== 'string' || !id) return null;
    try {
      return await this.get(id);
    } catch {
      return null;
    }
  }

  private async write(id: string, env: Obj): Promise<Obj> {
    const doc = { ...env, id, _postman_variable_scope: 'environment' };
    await atomicWriteJson(this.file(id), doc);
    return doc;
  }

  async create(name: string, values: unknown[] = []): Promise<Obj> {
    const v = validateEnvironment({ name, values });
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(randomUUID(), v.env);
  }

  async update(id: string, input: unknown): Promise<Obj> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Environment not found.');
    const v = validateEnvironment(input);
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(id, v.env);
  }

  async remove(id: string): Promise<void> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Environment not found.');
    await rm(this.file(id), { force: true });
  }

  /** Create or replace an environment under a given id (data import / rollback). */
  async put(id: string, input: unknown): Promise<Obj> {
    const v = validateEnvironment(input);
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(id, v.env);
  }

  async duplicate(id: string): Promise<Obj> {
    const src = await this.get(id);
    return this.write(randomUUID(), { ...structuredClone(src), name: `${src.name} copy` });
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
    const v = validateEnvironment(data, { requireName: false });
    if (!v.ok) throw new HttpError(400, v.error);
    const env = v.env;
    if (typeof env.name !== 'string' || !env.name.trim()) {
      if (env._postman_variable_scope === 'globals') env.name = 'Imported globals';
      else throw new HttpError(400, 'Environment "name" is missing or empty.');
    }
    let id = env.id;
    if (!isValidId(id) || id === GLOBALS_ID || (await this.exists(id))) id = randomUUID();
    return this.write(id, env);
  }

  async getGlobals(): Promise<Obj> {
    const empty = { id: GLOBALS_ID, name: 'Globals', values: [], _postman_variable_scope: 'globals' };
    let g: Obj | null = null;
    try {
      g = await this.read(this.globalsFile);
    } catch (e) {
      console.warn(`[molebila] Ignoring globals.json: ${(e as Error).message}`);
      return { ...empty, warning: `globals.json was ignored: ${(e as Error).message}` };
    }
    return g ? { ...g, id: GLOBALS_ID, name: g.name || 'Globals', _postman_variable_scope: 'globals' } : empty;
  }

  async setGlobals(input: unknown): Promise<Obj> {
    const v = validateEnvironment(input, { requireName: false });
    if (!v.ok) throw new HttpError(400, v.error);
    const doc: Obj = { ...v.env, id: GLOBALS_ID, name: v.env.name || 'Globals', _postman_variable_scope: 'globals' };
    delete doc.warning;
    await atomicWriteJson(this.globalsFile, doc);
    return doc;
  }
}

const h =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
      else {
        console.error('[molebila] environment error', e);
        res.status(500).json({ error: 'Internal error while accessing environments.' });
      }
    });
  };

const exportName = (name: unknown) => String(name ?? 'environment').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'environment';

function sendExport(res: Response, doc: Obj, suffix: string) {
  const out: Obj = { ...doc, _postman_exported_at: new Date().toISOString(), _postman_exported_using: 'molebila/1.0' };
  delete out.warning;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${exportName(doc.name)}.${suffix}.json"`);
  res.send(JSON.stringify(out, null, 2));
}

export type EnvironmentPort = Pick<EnvironmentStore, 'list' | 'exists' | 'get' | 'tryGet' | 'create' | 'update' | 'remove' | 'put' | 'duplicate' | 'import' | 'getGlobals' | 'setGlobals'>;
export function environmentsRouter(store: EnvironmentPort): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => void res.json(await store.list())));
  r.post('/', h(async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) throw new HttpError(400, 'Environment name is required.');
    res.status(201).json(await store.create(name.slice(0, 200), Array.isArray(req.body?.values) ? req.body.values : []));
  }));
  r.post('/import', h(async (req, res) => {
    if (req.body?.data === undefined) throw new HttpError(400, 'Body must be {"data": <environment JSON or string>}.');
    res.status(201).json(await store.import(req.body.data));
  }));
  r.get('/:id', h(async (req, res) => void res.json(await store.get(String(req.params.id)))));
  r.put('/:id', h(async (req, res) => void res.json(await store.update(String(req.params.id), req.body))));
  r.delete('/:id', h(async (req, res) => {
    await store.remove(String(req.params.id));
    res.status(204).end();
  }));
  r.post('/:id/duplicate', h(async (req, res) => void res.status(201).json(await store.duplicate(String(req.params.id)))));
  r.get('/:id/export', h(async (req, res) => sendExport(res, await store.get(String(req.params.id)), 'postman_environment')));
  return r;
}

export function globalsRouter(store: EnvironmentPort): Router {
  const r = Router();
  r.get('/', h(async (_req, res) => void res.json(await store.getGlobals())));
  r.put('/', h(async (req, res) => void res.json(await store.setGlobals(req.body))));
  r.get('/export', h(async (_req, res) => sendExport(res, await store.getGlobals(), 'postman_globals')));
  return r;
}
