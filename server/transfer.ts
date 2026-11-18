import { createHash, randomUUID } from 'node:crypto';
import { Router, raw } from 'express';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { APP_INFO } from './data.js';
import { validateEnvironment } from './environments.js';
import { HttpError } from './fsutil.js';
import { validateCollection } from './postman.js';
import { normalizeSettings } from './settings.js';
import { docFileName, isDocId, parseDocFileName, slugify } from './storage/ids.js';
import { migrateDoc, SCHEMA_VERSION } from './storage/migrations.js';
import type { BatchOp, Obj, StorageProvider } from './storage/types.js';

export const EXPORT_FORMAT = 'molebila-user-export';
export const MAX_ZIP_ENTRIES = 1000;
export type ConflictStrategy = 'skip' | 'overwrite' | 'duplicate';
export const STRATEGIES: ConflictStrategy[] = ['skip', 'overwrite', 'duplicate'];

export interface TransferLimits {
  maxImportBytes: number;
  maxDocBytes: number;
}
const sha256 = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
const pretty = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** Zip of the user's profile, preferences, globals, collections and environments. Never `auth.json`. */
export async function exportUser(storage: StorageProvider, userId: string, now = new Date()): Promise<Uint8Array> {
  const files = new Map<string, string>();
  const profile = await storage.users.get(userId);
  if (!profile) throw new HttpError(404, 'User not found.');
  files.set('profile.json', pretty(profile));
  files.set('preferences.json', pretty({ schemaVersion: SCHEMA_VERSION, settings: (await storage.preferences.get(userId)) ?? {} }));
  const globals = await storage.environments.getGlobals(userId);
  if (globals) files.set('globals.json', pretty({ schemaVersion: SCHEMA_VERSION, environment: globals }));
  for (const [dir, key, repo, nameOf] of [
    ['collections', 'collection', storage.collections, (d: Obj) => d.info?.name],
    ['environments', 'environment', storage.environments, (d: Obj) => d.name],
  ] as const) {
    for (const it of (await repo.list(userId)).items) {
      files.set(`${dir}/${docFileName(slugify(nameOf(it.doc)), it.id)}`, pretty({ schemaVersion: SCHEMA_VERSION, id: it.id, [key]: it.doc }));
    }
  }
  const manifest = {
    format: EXPORT_FORMAT,
    appVersion: APP_INFO.version,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    files: [...files].map(([path, text]) => ({ path, bytes: Buffer.byteLength(text), sha256: sha256(text) })),
  };
  const entries: Record<string, Uint8Array> = { 'manifest.json': strToU8(pretty(manifest)) };
  for (const [p, t] of files) entries[p] = strToU8(t);
  return zipSync(entries, { level: 6 });
}

const ENTRY_RE = /^(?:(profile|preferences|globals)\.json|(collections|environments)\/([^/]+))$/;

export interface ImportSummary {
  strategy: ConflictStrategy;
  collections: { added: number; replaced: number; skipped: number };
  environments: { added: number; replaced: number; skipped: number };
  preferences: 'replaced' | 'kept' | 'absent';
  globals: 'replaced' | 'added' | 'kept' | 'absent';
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, `${what} is not valid JSON.`);
  }
}

/** Validate everything, build a plan, then commit it through `applyBatch` (all-or-nothing). */
export async function importUser(storage: StorageProvider, userId: string, zip: Uint8Array, strategy: ConflictStrategy, limits: TransferLimits): Promise<ImportSummary> {
  if (!STRATEGIES.includes(strategy)) throw new HttpError(400, `Unknown strategy. Use ${STRATEGIES.join(', ')}.`);
  if (zip.length === 0) throw new HttpError(400, 'The file is empty.');
  if (zip.length > limits.maxImportBytes) throw new HttpError(413, 'The file is larger than the import limit.');

  // ---- 1. unzip with bounds (zip-bomb guard) ----
  let count = 0;
  let total = 0;
  let tooBig = false;
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith('/')) return false;
        count += 1;
        total += f.originalSize;
        if (count > MAX_ZIP_ENTRIES || total > limits.maxImportBytes || f.originalSize > Math.max(limits.maxDocBytes, 1024 * 1024)) {
          tooBig = true;
          throw new Error('limit');
        }
        return true;
      },
    });
  } catch {
    throw tooBig ? new HttpError(413, 'The archive has too many files or is too large when unpacked.') : new HttpError(400, 'The file is not a valid zip archive.');
  }
  const texts = new Map<string, string>();
  for (const [name, bytes] of Object.entries(raw)) {
    if (name !== 'manifest.json' && !ENTRY_RE.test(name)) throw new HttpError(400, `Unexpected entry in archive: "${name.slice(0, 80)}".`);
    texts.set(name, strFromU8(bytes));
  }

  // ---- 2. manifest, schema version, checksums ----
  const mText = texts.get('manifest.json');
  if (!mText) throw new HttpError(400, 'manifest.json is missing.');
  const manifest = parseJson(mText, 'manifest.json') as Obj;
  if (manifest?.format !== EXPORT_FORMAT) throw new HttpError(400, 'This is not a molebila user export.');
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1) throw new HttpError(400, 'manifest.json has no valid schemaVersion.');
  if (manifest.schemaVersion > SCHEMA_VERSION) throw new HttpError(400, `The export uses schemaVersion ${manifest.schemaVersion}; this app supports up to ${SCHEMA_VERSION}.`);
  if (!Array.isArray(manifest.files)) throw new HttpError(400, 'manifest.json has no file list.');
  const listed = new Set<string>();
  for (const f of manifest.files) {
    if (typeof f?.path !== 'string' || typeof f?.sha256 !== 'string') throw new HttpError(400, 'manifest.json has a malformed file entry.');
    const text = texts.get(f.path);
    if (text === undefined) throw new HttpError(400, `Archive is missing "${f.path}" listed in the manifest.`);
    if (sha256(text) !== f.sha256) throw new HttpError(400, `Checksum mismatch for "${f.path}". The archive is damaged or was edited.`);
    listed.add(f.path);
  }
  for (const name of texts.keys()) if (name !== 'manifest.json' && !listed.has(name)) throw new HttpError(400, `"${name}" is not listed in the manifest.`);

  // ---- 3. validate every document before touching storage ----
  const cols: { id: string; doc: Obj }[] = [];
  const envs: { id: string; doc: Obj }[] = [];
  let prefs: Obj | undefined;
  let globals: Obj | undefined;
  for (const [name, text] of texts) {
    const m = ENTRY_RE.exec(name);
    if (!m) continue; // manifest
    const [, single, dir, file] = m;
    const doc = parseJson(text, name);
    if (single === 'profile') {
      migrateDoc('profile', doc); // validated but never applied: identity is not importable
    } else if (single === 'preferences') {
      const d = migrateDoc('preferences', doc);
      const n = normalizeSettings(d.settings);
      if (!n.ok) throw new HttpError(400, `preferences.json: ${n.error}`);
      prefs = n.settings as unknown as Obj;
    } else if (single === 'globals') {
      const d = migrateDoc('globals', doc);
      const v = validateEnvironment(d.environment, { requireName: false });
      if (!v.ok) throw new HttpError(400, `globals.json: ${v.error}`);
      globals = v.env;
    } else {
      const parsed = parseDocFileName(file);
      if (!parsed) throw new HttpError(400, `"${name}" must be named <slug>--<id>.json.`);
      const kind = dir === 'collections' ? 'collection' : 'environment';
      const d = migrateDoc(kind, doc);
      if (d.id !== parsed.id || !isDocId(d.id)) throw new HttpError(400, `"${name}": id does not match the file name.`);
      if (dir === 'collections') {
        const v = validateCollection(d.collection);
        if (!v.ok) throw new HttpError(400, `"${name}": ${v.error}`);
        v.collection.info._postman_id = d.id;
        cols.push({ id: d.id, doc: v.collection });
      } else {
        const v = validateEnvironment(d.environment);
        if (!v.ok) throw new HttpError(400, `"${name}": ${v.error}`);
        envs.push({ id: d.id, doc: { ...v.env, id: d.id, _postman_variable_scope: 'environment' } });
      }
    }
  }

  // ---- 4. plan against current state ----
  const ops: BatchOp[] = [];
  const summary: ImportSummary = {
    strategy,
    collections: { added: 0, replaced: 0, skipped: 0 },
    environments: { added: 0, replaced: 0, skipped: 0 },
    preferences: 'absent',
    globals: 'absent',
  };
  for (const [kind, items, repo, counts] of [
    ['collection', cols, storage.collections, summary.collections],
    ['environment', envs, storage.environments, summary.environments],
  ] as const) {
    for (const it of items) {
      const exists = await repo.exists(userId, it.id);
      const nameOf = (d: Obj) => String(kind === 'collection' ? d.info?.name : d.name);
      if (strategy === 'duplicate') {
        const id = kind === 'collection' ? randomUUID() : randomUUID();
        const doc = structuredClone(it.doc);
        if (kind === 'collection') doc.info._postman_id = id;
        else doc.id = id;
        ops.push({ kind, op: 'put', id, name: nameOf(doc), doc });
        counts.added += 1;
      } else if (exists && strategy === 'skip') {
        counts.skipped += 1;
      } else {
        ops.push({ kind, op: 'put', id: it.id, name: nameOf(it.doc), doc: it.doc });
        if (exists) counts.replaced += 1;
        else counts.added += 1;
      }
    }
  }
  if (prefs) {
    if (strategy === 'overwrite') {
      ops.push({ kind: 'preferences', op: 'put', doc: prefs });
      summary.preferences = 'replaced';
    } else summary.preferences = 'kept';
  }
  if (globals) {
    const current = await storage.environments.getGlobals(userId);
    const doc = { ...globals, id: 'globals', name: globals.name || 'Globals', _postman_variable_scope: 'globals' };
    if (strategy === 'overwrite' || (strategy === 'skip' && !current)) {
      ops.push({ kind: 'globals', op: 'put', doc });
      summary.globals = current ? 'replaced' : 'added';
    } else summary.globals = 'kept';
  }

  // ---- 5. commit: all or nothing ----
  if (ops.length) await storage.applyBatch(userId, ops);
  return summary;
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

/** `GET /export` and `POST /import` for the signed-in user. `userId` comes from `res.locals` only. */
export function accountRouter(storage: StorageProvider, limits: TransferLimits): Router {
  const r = Router();
  r.get('/export', async (_req, res) => {
    const zip = await exportUser(storage, res.locals.userId);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="molebila-export-${stamp()}.zip"`);
    res.send(Buffer.from(zip));
  });
  r.post('/import', raw({ type: () => true, limit: limits.maxImportBytes }), async (req, res) => {
    const strategy = String(req.query.strategy ?? 'skip') as ConflictStrategy;
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      res.json(await importUser(storage, res.locals.userId, new Uint8Array(body), strategy, limits));
    } catch (e) {
      if (e instanceof HttpError) res.status(e.status).json({ error: e.message });
      else throw e;
    }
  });
  return r;
}
