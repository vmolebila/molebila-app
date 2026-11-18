import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { CollectionPort } from './collections.js';
import { GLOBALS_ID, validateEnvironment, type EnvironmentPort } from './environments.js';
import { HttpError, atomicWriteJson, isValidId } from './fsutil.js';
import { LogStore, isLogEntry, type LogEntry } from './logs.js';
import { validateCollection } from './postman.js';
import { scrubSecrets } from './redact.js';
import { mergeSettings, normalizeSettings, type AppSettings, type SettingsPort } from './settings.js';
import type { WorkspacePort } from './workspace.js';
import { validateSnapshot, type WorkspaceSnapshot } from '../shared/workspace.js';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const BUNDLE_FORMAT = 'molebila-backup';
export const BUNDLE_VERSION = 1;
export const APP_INFO = { name: 'molebila', version: '1.2.0' };
export const DATA_TYPES = ['collections', 'environments', 'globals', 'settings', 'workspace', 'logs'] as const;
export type DataType = (typeof DATA_TYPES)[number];
export const DEFAULT_INCLUDE: DataType[] = ['collections', 'environments', 'globals', 'settings'];
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 500;
export const MAX_ZIP_BYTES = 50 * 1024 * 1024;
export const KEEP_BACKUPS = 10;
const BACKUP_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

export interface DataStores {
  collections: CollectionPort;
  environments: EnvironmentPort;
  settings: SettingsPort;
  workspace: WorkspacePort;
  logs: LogStore;
  backupsDir: string;
}

export interface DataState {
  collections: Obj[];
  environments: Obj[];
  globals: Obj;
  settings: AppSettings;
  workspace: WorkspaceSnapshot | null;
  logs: LogEntry[];
}

// ---------- canonical JSON + checksum ----------

/** Deterministic JSON: object keys sorted recursively, array order kept, undefined dropped. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',')}]`;
  const keys = Object.keys(v as Obj).filter((k) => (v as Obj)[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Obj)[k])}`).join(',')}}`;
}

export const checksumOf = (data: unknown) => `sha256:${createHash('sha256').update(canonicalJson(data)).digest('hex')}`;

// ---------- secrets ----------

const isSecret = (v: Obj) => v && v.type === 'secret';

/** Secret-type values (environments, globals, collection variables) of a state. */
export function collectSecrets(state: Partial<DataState>): string[] {
  const out = new Set<string>();
  const add = (list: unknown) => Array.isArray(list) && list.forEach((v) => isSecret(v) && v.value && out.add(String(v.value)));
  state.environments?.forEach((e) => add(e.values));
  add(state.globals?.values);
  state.collections?.forEach((c) => add(c.variable));
  return [...out];
}

/** Secret values -> "" (keys kept) and scrub the secret strings out of logs and drafts. */
export function stripSecrets<T extends Partial<DataState>>(data: T, secrets = collectSecrets(data)): T {
  const d = structuredClone(data) as Obj;
  const blank = (list: unknown) => Array.isArray(list) && list.forEach((v) => isSecret(v) && (v.value = ''));
  d.environments?.forEach((e: Obj) => blank(e.values));
  if (d.globals) blank(d.globals.values);
  d.collections?.forEach((c: Obj) => blank(c.variable));
  const deep = (v: unknown): unknown => (typeof v === 'string' ? scrubSecrets(v, secrets) : Array.isArray(v) ? v.map(deep) : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
  if (d.logs) d.logs = deep(d.logs);
  if (d.workspace) d.workspace = deep(d.workspace);
  return d as T;
}

// ---------- current state / bundle ----------

export async function currentState(s: DataStores): Promise<DataState> {
  const [cols, envs, globals, settings, ws, logs] = await Promise.all([s.collections.list(), s.environments.list(), s.environments.getGlobals(), s.settings.get(), s.workspace.read(), s.logs.all()]);
  const g = { ...globals };
  delete g.warning;
  return { collections: cols.collections, environments: envs.environments, globals: g, settings, workspace: ws.snapshot, logs };
}

export async function summary(s: DataStores) {
  const st = await currentState(s);
  return {
    collections: st.collections.length,
    environments: st.environments.length,
    globals: Array.isArray(st.globals.values) ? st.globals.values.length : 0,
    settings: 1,
    workspace: st.workspace?.tabs.length ?? 0,
    logs: st.logs.length,
    secrets: collectSecrets(st).length,
  };
}

export interface Bundle {
  format: typeof BUNDLE_FORMAT;
  version: number;
  exportedAt: string;
  app: { name: string; version: string };
  includes: DataType[];
  secretsIncluded: boolean;
  checksum: string;
  data: Partial<DataState>;
}

export function makeBundle(state: DataState, include: DataType[], secrets: boolean, now = new Date()): Bundle {
  const inc = DATA_TYPES.filter((t) => include.includes(t));
  let data: Partial<DataState> = {};
  for (const t of inc) (data as Obj)[t] = structuredClone(state[t]);
  if (!secrets) data = stripSecrets(data, collectSecrets(state));
  return { format: BUNDLE_FORMAT, version: BUNDLE_VERSION, exportedAt: now.toISOString(), app: APP_INFO, includes: inc, secretsIncluded: secrets, checksum: checksumOf(data), data };
}

const safeName = (s: unknown) => String(s ?? 'item').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'item';

/** Postman-compatible ZIP: native files only (no settings, drafts or logs). */
export function makePostmanZip(state: DataState, secrets: boolean): Uint8Array {
  const d = secrets ? state : stripSecrets(state);
  const files: Record<string, Uint8Array> = {};
  for (const c of d.collections) files[`collections/${safeName(c.info?.name)}-${c.info._postman_id}.postman_collection.json`] = strToU8(JSON.stringify(c, null, 2));
  for (const e of d.environments) files[`environments/${safeName(e.name)}-${e.id}.postman_environment.json`] = strToU8(JSON.stringify(e, null, 2));
  files['globals.json'] = strToU8(JSON.stringify(d.globals, null, 2));
  return zipSync(files, { level: 6 });
}

export const stamp = (d = new Date()) => {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

// ---------- import detection ----------

export interface ImportFile {
  name: string;
  data: Buffer;
}

export interface Parsed {
  collections: Obj[];
  environments: Obj[];
  globals: Obj | null;
  settings: Obj | null;
  workspace: WorkspaceSnapshot | null;
  logs: LogEntry[];
  /** Types the input explicitly contained (drives "replace everything included"). */
  present: Set<DataType>;
  recognized: string[];
  warnings: string[];
  secretsPresent: boolean;
}

const emptyParsed = (): Parsed => ({ collections: [], environments: [], globals: null, settings: null, workspace: null, logs: [], present: new Set(), recognized: [], warnings: [], secretsPresent: false });

/** Reject path traversal / absolute paths in ZIP entry names. */
export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 300 || name.includes('\0')) return false;
  if (name.startsWith('/') || name.startsWith('\\') || /^[A-Za-z]:/.test(name)) return false;
  return !name.split(/[\\/]/).some((seg) => seg === '..');
}

/** Read a ZIP in memory (never extracted to disk), enforcing entry-count and size caps. */
export function readZip(buf: Uint8Array, label = 'ZIP'): { name: string; text: string }[] {
  let count = 0;
  let total = 0;
  let problem: string | null = null;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(buf, {
      filter: (f) => {
        if (problem) return false;
        if (++count > MAX_ZIP_ENTRIES) problem = `${label} has more than ${MAX_ZIP_ENTRIES} entries.`;
        else if (!isSafeEntryName(f.name)) problem = `${label} contains an unsafe entry name "${f.name.slice(0, 80)}" (path traversal is not allowed).`;
        else if ((total += f.originalSize) > MAX_ZIP_BYTES) problem = `${label} is larger than ${MAX_ZIP_BYTES / 1024 / 1024} MB uncompressed.`;
        return !problem && f.name.toLowerCase().endsWith('.json') && !f.name.endsWith('/');
      },
    });
  } catch (e) {
    throw new HttpError(400, problem ?? `${label} could not be read: ${(e as Error).message}`);
  }
  if (problem) throw new HttpError(400, problem);
  const out: { name: string; text: string }[] = [];
  let actual = 0;
  for (const [name, data] of Object.entries(files)) {
    actual += data.length;
    if (actual > MAX_ZIP_BYTES) throw new HttpError(400, `${label} is larger than ${MAX_ZIP_BYTES / 1024 / 1024} MB uncompressed.`);
    out.push({ name, text: new TextDecoder().decode(data) });
  }
  return out;
}

const hasSecrets = (list: unknown) => Array.isArray(list) && list.some((v) => isSecret(v) && v.value);

function addCollection(p: Parsed, src: string, c: unknown) {
  const v = validateCollection(c);
  if (!v.ok) return void p.warnings.push(`${src}: skipped collection: ${v.error}`);
  p.collections.push(v.collection);
  p.present.add('collections');
  if (hasSecrets(v.collection.variable)) p.secretsPresent = true;
  p.recognized.push(`${src}: collection "${v.collection.info.name}"`);
}

function addEnvironment(p: Parsed, src: string, e: unknown) {
  const v = validateEnvironment(e, { requireName: false });
  if (!v.ok) return void p.warnings.push(`${src}: skipped environment: ${v.error}`);
  if (v.env._postman_variable_scope === 'globals') return addGlobals(p, src, v.env);
  if (typeof v.env.name !== 'string' || !v.env.name.trim()) return void p.warnings.push(`${src}: skipped environment without a name.`);
  p.environments.push(v.env);
  p.present.add('environments');
  if (hasSecrets(v.env.values)) p.secretsPresent = true;
  p.recognized.push(`${src}: environment "${v.env.name}"`);
}

function addGlobals(p: Parsed, src: string, g: unknown) {
  const input = Array.isArray(g) ? { values: g } : g;
  const v = validateEnvironment(input, { requireName: false });
  if (!v.ok) return void p.warnings.push(`${src}: skipped globals: ${v.error}`);
  const merged = new Map<string, Obj>((p.globals?.values ?? []).map((x: Obj) => [x.key, x]));
  for (const x of v.env.values) merged.set(x.key, x);
  p.globals = { ...(p.globals ?? {}), ...v.env, id: GLOBALS_ID, name: 'Globals', _postman_variable_scope: 'globals', values: [...merged.values()] };
  p.present.add('globals');
  if (hasSecrets(v.env.values)) p.secretsPresent = true;
  p.recognized.push(`${src}: globals (${v.env.values.length} variable${v.env.values.length === 1 ? '' : 's'})`);
}

function parseBundle(p: Parsed, src: string, b: Obj) {
  if (typeof b.version !== 'number') throw new HttpError(400, `${src}: molebila backup without a numeric "version".`);
  if (b.version > BUNDLE_VERSION) throw new HttpError(400, `${src} was created by a newer molebila (backup format v${b.version}). This version supports up to v${BUNDLE_VERSION}. Please update molebila.`);
  if (!isObj(b.data)) throw new HttpError(400, `${src}: molebila backup has no "data" object.`);
  if (typeof b.checksum !== 'string' || b.checksum !== checksumOf(b.data)) p.warnings.push(`${src}: checksum does not match. The file may have been edited or damaged; review the preview before importing.`);
  const d = b.data;
  p.recognized.push(`${src}: molebila backup v${b.version} (${Array.isArray(b.includes) ? b.includes.join(', ') : 'unknown contents'})`);
  if (Array.isArray(d.collections)) {
    p.present.add('collections');
    d.collections.forEach((c: unknown, i: number) => addCollection(p, `${src} collections[${i}]`, c));
  }
  if (Array.isArray(d.environments)) {
    p.present.add('environments');
    d.environments.forEach((e: unknown, i: number) => addEnvironment(p, `${src} environments[${i}]`, e));
  }
  if (d.globals !== undefined) addGlobals(p, `${src} globals`, d.globals);
  if (d.settings !== undefined) {
    const n = normalizeSettings(d.settings);
    if (n.ok) {
      p.settings = d.settings;
      p.present.add('settings');
      p.recognized.push(`${src}: settings`);
    } else p.warnings.push(`${src}: skipped settings: ${n.error}`);
  }
  if (d.workspace !== undefined && d.workspace !== null) {
    const v = validateSnapshot(d.workspace);
    if (v.ok) {
      p.workspace = v.snapshot;
      p.present.add('workspace');
      p.recognized.push(`${src}: workspace drafts (${v.snapshot.tabs.length} tab${v.snapshot.tabs.length === 1 ? '' : 's'})`);
    } else p.warnings.push(`${src}: skipped workspace drafts: ${v.error}`);
  }
  if (Array.isArray(d.logs)) {
    p.present.add('logs');
    const ok = d.logs.filter(isLogEntry);
    if (ok.length < d.logs.length) p.warnings.push(`${src}: skipped ${d.logs.length - ok.length} invalid log entr${d.logs.length - ok.length === 1 ? 'y' : 'ies'}.`);
    p.logs.push(...ok);
    p.recognized.push(`${src}: ${ok.length} log entr${ok.length === 1 ? 'y' : 'ies'}`);
  }
}

/** Postman "data dump" (best effort; not a stable public format). */
function parseDump(p: Parsed, src: string, d: Obj) {
  p.recognized.push(`${src}: Postman data dump (best effort)`);
  if (Array.isArray(d.collections)) {
    d.collections.forEach((c: Obj, i: number) => {
      const where = `${src} collections[${i}]${c?.name || c?.info?.name ? ` "${c.name ?? c.info.name}"` : ''}`;
      if (isObj(c) && (Array.isArray(c.requests) || Array.isArray(c.order)) && !c.info) p.warnings.push(`${where}: ignored, Postman v1 collection format is not supported (export it as v2.1 from Postman).`);
      else addCollection(p, where, c);
    });
  }
  if (Array.isArray(d.environments)) d.environments.forEach((e: unknown, i: number) => addEnvironment(p, `${src} environments[${i}]`, e));
  if (d.globals !== undefined) addGlobals(p, `${src} globals`, d.globals);
  const ignored = Object.keys(d).filter((k) => !['collections', 'environments', 'globals', 'version'].includes(k));
  if (ignored.length) p.warnings.push(`${src}: ignored unsupported dump sections: ${ignored.join(', ')}.`);
}

export function parseJsonValue(p: Parsed, src: string, v: unknown) {
  if (Array.isArray(v)) {
    if (v.length === 0) return void p.warnings.push(`${src}: empty array, nothing to import.`);
    return v.forEach((x, i) => parseJsonValue(p, `${src}[${i}]`, x));
  }
  if (!isObj(v)) return void p.warnings.push(`${src}: not a JSON object, skipped.`);
  if (v.format === BUNDLE_FORMAT) return parseBundle(p, src, v);
  if (isObj(v.info) && 'item' in v) return addCollection(p, src, v);
  if (Array.isArray(v.values) && !('collections' in v)) return v._postman_variable_scope === 'globals' ? addGlobals(p, src, v) : addEnvironment(p, src, v);
  if (Array.isArray(v.collections) || Array.isArray(v.environments) || Array.isArray(v.globals)) return parseDump(p, src, v);
  p.warnings.push(`${src}: not recognized (expected a molebila backup, a Postman collection/environment/globals file, a Postman data dump or a ZIP of them).`);
}

/** Detect and parse every input. Nothing is written. Throws HttpError for fatal problems. */
export function parseImport(files: ImportFile[], text?: string): Parsed {
  const p = emptyParsed();
  const total = files.reduce((n, f) => n + f.data.length, 0) + Buffer.byteLength(text ?? '');
  if (total > MAX_UPLOAD_BYTES) throw new HttpError(413, `Import is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  const handleText = (src: string, t: string) => {
    let v: unknown;
    try {
      v = JSON.parse(t.replace(/^\uFEFF/, ''));
    } catch (e) {
      return void p.warnings.push(`${src}: not valid JSON (${(e as Error).message}).`);
    }
    parseJsonValue(p, src, v);
  };
  for (const f of files) {
    const name = String(f.name || 'file').slice(0, 200);
    if (f.data.length >= 4 && f.data[0] === 0x50 && f.data[1] === 0x4b && f.data[2] === 0x03 && f.data[3] === 0x04) {
      const entries = readZip(f.data, name);
      if (entries.length === 0) p.warnings.push(`${name}: ZIP contains no .json files.`);
      for (const e of entries) handleText(`${name}/${e.name}`, e.text);
    } else handleText(name, f.data.toString('utf8'));
  }
  if (text && text.trim()) handleText('pasted JSON', text);
  return p;
}

// ---------- plan (preview) ----------

export type Strategy = 'merge' | 'overwrite' | 'replace';
export const STRATEGIES: Strategy[] = ['merge', 'overwrite', 'replace'];

export interface PlanItem {
  type: 'collection' | 'environment' | 'globals' | 'settings' | 'workspace' | 'logs';
  id?: string;
  name: string;
  status: 'new' | 'conflict';
  conflictBy?: 'id' | 'name';
  detail?: string;
}

export function planImport(parsed: Parsed, state: DataState) {
  const items: PlanItem[] = [];
  const colIds = new Map(state.collections.map((c) => [c.info._postman_id, c]));
  const colNames = new Set(state.collections.map((c) => c.info.name));
  for (const c of parsed.collections) {
    const id = c.info._postman_id;
    const byId = typeof id === 'string' && colIds.has(id);
    const byName = colNames.has(c.info.name);
    const same = byId && canonicalJson(colIds.get(id)) === canonicalJson(c);
    items.push({ type: 'collection', id, name: c.info.name, status: byId || byName ? 'conflict' : 'new', conflictBy: byId ? 'id' : byName ? 'name' : undefined, detail: same ? 'identical, will be skipped' : undefined });
  }
  const envIds = new Map(state.environments.map((e) => [e.id, e]));
  const envNames = new Set(state.environments.map((e) => e.name));
  for (const e of parsed.environments) {
    const byId = typeof e.id === 'string' && envIds.has(e.id);
    const byName = envNames.has(e.name);
    const same = byId && canonicalJson(envIds.get(e.id)) === canonicalJson(e);
    items.push({ type: 'environment', id: e.id, name: e.name, status: byId || byName ? 'conflict' : 'new', conflictBy: byId ? 'id' : byName ? 'name' : undefined, detail: same ? 'identical, will be skipped' : undefined });
  }
  if (parsed.globals) {
    const existing = new Set((state.globals.values ?? []).map((v: Obj) => v.key));
    const clash = parsed.globals.values.filter((v: Obj) => existing.has(v.key)).length;
    items.push({ type: 'globals', name: `Globals (${parsed.globals.values.length} variables)`, status: clash ? 'conflict' : 'new', conflictBy: clash ? 'name' : undefined, detail: clash ? `${clash} variable name(s) already exist` : undefined });
  }
  if (parsed.settings) items.push({ type: 'settings', name: 'Settings', status: 'conflict', detail: 'merged key by key' });
  if (parsed.workspace) items.push({ type: 'workspace', name: `Workspace drafts (${parsed.workspace.tabs.length} tabs)`, status: state.workspace ? 'conflict' : 'new', detail: 'only applied with "Replace current workspace drafts"' });
  if (parsed.logs.length) {
    const ids = new Set(state.logs.map((l) => l.id));
    const dup = parsed.logs.filter((l) => ids.has(l.id)).length;
    items.push({ type: 'logs', name: `Request log (${parsed.logs.length} entries)`, status: dup ? 'conflict' : 'new', detail: dup ? `${dup} already present (deduplicated by id)` : undefined });
  }
  const count = (t: PlanItem['type']) => {
    const of = items.filter((i) => i.type === t);
    return { total: of.length, new: of.filter((i) => i.status === 'new').length, conflict: of.filter((i) => i.status === 'conflict').length };
  };
  return {
    items,
    counts: { collections: count('collection'), environments: count('environment'), globals: parsed.globals ? parsed.globals.values.length : 0, settings: !!parsed.settings, workspace: parsed.workspace?.tabs.length ?? 0, logs: parsed.logs.length },
    present: [...parsed.present],
    recognized: parsed.recognized,
    warnings: parsed.warnings,
    secretsPresent: parsed.secretsPresent,
    nothing: items.length === 0,
  };
}

// ---------- apply ----------

export interface ApplyOptions {
  strategy: Strategy;
  replaceWorkspace?: boolean;
  confirm?: string;
}
export interface ApplyHooks {
  /** Tests: throw after N successful writes to exercise rollback. */
  failAfterWrites?: number;
}

/** Compute the target state from the current state + parsed input (pure). */
export function computeTarget(state: DataState, parsed: Parsed, opts: ApplyOptions): { target: DataState; affectedCollectionIds: string[]; stats: Obj } {
  const s = opts.strategy;
  const stats = { added: 0, replaced: 0, removed: 0, renamedIds: 0, unchanged: 0 };
  const affected = new Set<string>();

  const mergeList = <T extends Obj>(existing: T[], incoming: T[], idOf: (x: T) => string | undefined, nameOf: (x: T) => string, setId: (x: T, id: string) => void, type: DataType): T[] => {
    if (s === 'replace' && parsed.present.has(type)) {
      const next = new Map<string, T>();
      for (const x of incoming) {
        let id = idOf(x);
        if (!isValidId(id) || next.has(id!) || id === GLOBALS_ID) {
          id = randomUUID();
          setId(x, id);
        }
        next.set(id!, x);
      }
      for (const e of existing) {
        const id = idOf(e)!;
        if (next.has(id)) {
          stats.replaced++;
          affected.add(id);
        } else {
          stats.removed++;
          affected.add(id);
        }
      }
      stats.added += [...next.keys()].filter((id) => !existing.some((e) => idOf(e) === id)).length;
      return [...next.values()];
    }
    const out = new Map(existing.map((e) => [idOf(e)!, e]));
    const names = new Set(existing.map(nameOf));
    for (const x of incoming) {
      let id = idOf(x);
      const idClash = isValidId(id) && out.has(id!);
      if (idClash && canonicalJson(out.get(id!)) === canonicalJson(x)) {
        stats.unchanged++; // already present and identical: nothing to do
        continue;
      }
      if (s === 'overwrite' && idClash) {
        out.set(id!, x);
        stats.replaced++;
        affected.add(id!);
        continue;
      }
      // merge (and non-matching overwrite): keep existing, add imported with a new id on conflict
      if (!isValidId(id) || idClash || id === GLOBALS_ID) {
        id = randomUUID();
        setId(x, id);
        stats.renamedIds++;
      }
      out.set(id!, x);
      names.add(nameOf(x));
      stats.added++;
    }
    return [...out.values()];
  };

  const target: DataState = structuredClone(state);
  const inCols = structuredClone(parsed.collections);
  const inEnvs = structuredClone(parsed.environments);
  target.collections = mergeList(target.collections, inCols, (c) => c.info?._postman_id, (c) => c.info.name, (c, id) => (c.info._postman_id = id), 'collections');
  const envAffected = new Set<string>();
  target.environments = mergeList(target.environments, inEnvs, (e) => e.id, (e) => e.name, (e, id) => (e.id = id), 'environments');
  void envAffected;

  if (parsed.globals) {
    if (s === 'merge') {
      const keys = new Set((target.globals.values ?? []).map((v: Obj) => v.key));
      target.globals = { ...target.globals, values: [...(target.globals.values ?? []), ...parsed.globals.values.filter((v: Obj) => !keys.has(v.key))] };
    } else target.globals = { ...parsed.globals, id: GLOBALS_ID, name: 'Globals', _postman_variable_scope: 'globals' };
  }
  if (parsed.settings) {
    const n = normalizeSettings(mergeSettings(target.settings, parsed.settings));
    if (n.ok) target.settings = n.settings;
  }
  if (parsed.workspace && opts.replaceWorkspace) target.workspace = parsed.workspace;
  if (parsed.logs.length) {
    const ids = new Set(target.logs.map((l) => l.id));
    target.logs = [...target.logs, ...parsed.logs.filter((l) => !ids.has(l.id) && (ids.add(l.id), true))];
  }
  // only collection ids that existed before matter for open tabs
  const before = new Set(state.collections.map((c) => c.info._postman_id));
  return { target, affectedCollectionIds: [...affected].filter((id) => before.has(id)), stats };
}

/** Write a full state to disk (each file atomic). `tick` is called after each write. */
async function writeState(s: DataStores, from: DataState, to: DataState, tick: () => void) {
  const toCols = new Set(to.collections.map((c) => c.info._postman_id));
  for (const c of to.collections) {
    const prev = from.collections.find((x) => x.info._postman_id === c.info._postman_id);
    if (prev && canonicalJson(prev) === canonicalJson(c)) continue;
    await s.collections.put(c.info._postman_id, c);
    tick();
  }
  for (const c of from.collections) {
    if (!toCols.has(c.info._postman_id)) {
      await s.collections.remove(c.info._postman_id);
      tick();
    }
  }
  const toEnvs = new Set(to.environments.map((e) => e.id));
  for (const e of to.environments) {
    const prev = from.environments.find((x) => x.id === e.id);
    if (prev && canonicalJson(prev) === canonicalJson(e)) continue;
    await s.environments.put(e.id, e);
    tick();
  }
  for (const e of from.environments) {
    if (!toEnvs.has(e.id)) {
      await s.environments.remove(e.id);
      tick();
    }
  }
  if (canonicalJson(from.globals) !== canonicalJson(to.globals)) {
    await s.environments.setGlobals(to.globals);
    tick();
  }
  if (canonicalJson(from.settings) !== canonicalJson(to.settings)) {
    await s.settings.replace(to.settings);
    tick();
  }
  if (canonicalJson(from.workspace) !== canonicalJson(to.workspace)) {
    if (to.workspace) await s.workspace.write(to.workspace, undefined);
    else await s.workspace.clear();
    tick();
  }
  if (canonicalJson(from.logs) !== canonicalJson(to.logs)) {
    await s.logs.replaceAll(to.logs);
    tick();
  }
}

export async function listBackups(dir: string) {
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const id = n.slice(0, -5);
    if (!BACKUP_ID_RE.test(id)) continue;
    const st = await stat(path.join(dir, n));
    out.push({ id, name: n, createdAt: st.mtime.toISOString(), size: st.size });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

export async function writeSnapshot(s: DataStores, state: DataState, now = new Date()): Promise<string> {
  await mkdir(s.backupsDir, { recursive: true });
  const id = `pre-import-${stamp(now)}-${String(now.getMilliseconds()).padStart(3, '0')}`;
  await atomicWriteJson(path.join(s.backupsDir, `${id}.json`), JSON.stringify(makeBundle(state, [...DATA_TYPES], true, now), null, 2));
  const all = (await listBackups(s.backupsDir)).filter((b) => b.id.startsWith('pre-import-'));
  for (const old of all.slice(KEEP_BACKUPS)) await rm(path.join(s.backupsDir, old.name), { force: true });
  return id;
}

export async function applyImport(s: DataStores, parsed: Parsed, opts: ApplyOptions, hooks: ApplyHooks = {}) {
  if (!STRATEGIES.includes(opts.strategy)) throw new HttpError(400, 'Unknown import strategy.');
  if (opts.strategy === 'replace' && opts.confirm !== 'REPLACE') throw new HttpError(400, 'Type REPLACE to confirm replacing everything included in the file.');
  const plan = planImport(parsed, await currentState(s));
  if (plan.nothing) throw new HttpError(400, 'Nothing importable was found in the selected files.');

  const state = await currentState(s);
  const { target, affectedCollectionIds, stats } = computeTarget(state, parsed, opts);
  // validate everything before the first write
  for (const c of target.collections) if (!validateCollection(c).ok) throw new HttpError(400, `Collection "${c.info?.name}" is invalid.`);
  for (const e of target.environments) if (!validateEnvironment(e).ok) throw new HttpError(400, `Environment "${e.name}" is invalid.`);

  const snapshot = opts.strategy === 'merge' ? null : await writeSnapshot(s, state);
  let writes = 0;
  const tick = () => {
    writes++;
    if (hooks.failAfterWrites !== undefined && writes >= hooks.failAfterWrites) throw new Error('Injected failure during apply');
  };
  try {
    await writeState(s, state, target, tick);
  } catch (e) {
    // roll back to the state captured before the first write
    try {
      const now = await currentState(s);
      await writeState(s, now, state, () => {});
    } catch (re) {
      console.error('[molebila] rollback failed', re);
      throw new HttpError(500, `Import failed (${(e as Error).message}) and the automatic rollback also failed. Restore "${snapshot ?? 'the previous state'}" from Settings > Data > Backups.`);
    }
    throw new HttpError(500, `Import failed and was rolled back, nothing was changed: ${(e as Error).message}`);
  }
  return { ok: true, strategy: opts.strategy, snapshot, affectedCollectionIds, workspaceReplaced: !!(parsed.workspace && opts.replaceWorkspace), stats, warnings: parsed.warnings };
}

// ---------- routes ----------

function decodeFiles(body: Obj): ImportFile[] {
  if (body.files === undefined) return [];
  if (!Array.isArray(body.files) || body.files.length > 100) throw new HttpError(400, '"files" must be an array of at most 100 {name, base64} objects.');
  return body.files.map((f: Obj, i: number) => {
    if (!isObj(f) || typeof f.base64 !== 'string') throw new HttpError(400, `files[${i}] must be {name, base64}.`);
    return { name: typeof f.name === 'string' ? f.name : `file-${i + 1}`, data: Buffer.from(f.base64, 'base64') };
  });
}

async function parsedFromRequest(s: DataStores, body: Obj): Promise<Parsed> {
  if (typeof body.backupId === 'string') {
    if (!BACKUP_ID_RE.test(body.backupId)) throw new HttpError(400, 'Invalid backup id.');
    let data: Buffer;
    try {
      data = await readFile(path.join(s.backupsDir, `${body.backupId}.json`));
    } catch {
      throw new HttpError(404, 'Backup not found.');
    }
    return parseImport([{ name: `${body.backupId}.json`, data }]);
  }
  const files = decodeFiles(body);
  const text = typeof body.text === 'string' ? body.text : undefined;
  if (files.length === 0 && !text?.trim()) throw new HttpError(400, 'Choose at least one file or paste JSON.');
  return parseImport(files, text);
}

export function dataRouter(s: DataStores, hooks: ApplyHooks = {}): Router {
  const r = Router();
  const h = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
    void fn(req, res).catch((e) => {
      const status = typeof e?.status === 'number' ? e.status : 500;
      if (status === 500) console.error('[molebila] data error', e);
      res.status(status).json({ error: status === 500 && !(e instanceof HttpError) ? 'Internal error while processing data.' : e.message });
    });

  r.get('/summary', h(async (_req, res) => void res.json(await summary(s))));

  r.get('/export', h(async (req, res) => {
    const include = typeof req.query.include === 'string' && req.query.include ? (req.query.include.split(',').filter((t) => (DATA_TYPES as readonly string[]).includes(t)) as DataType[]) : DEFAULT_INCLUDE;
    const secrets = req.query.secrets === '1' || req.query.secrets === 'true';
    const state = await currentState(s);
    const now = new Date();
    if (req.query.format === 'zip') {
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="molebila-postman-${stamp(now)}.zip"`);
      res.send(Buffer.from(makePostmanZip(state, secrets)));
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="molebila-backup-${stamp(now)}.json"`);
    res.send(JSON.stringify(makeBundle(state, include, secrets, now), null, 2));
  }));

  r.post('/import/preview', h(async (req, res) => {
    const parsed = await parsedFromRequest(s, req.body ?? {});
    res.json(planImport(parsed, await currentState(s)));
  }));

  r.post('/import/apply', h(async (req, res) => {
    const body = req.body ?? {};
    const parsed = await parsedFromRequest(s, body);
    res.json(await applyImport(s, parsed, { strategy: body.strategy ?? 'merge', replaceWorkspace: body.replaceWorkspace === true, confirm: body.confirm }, hooks));
  }));

  r.get('/backups', h(async (_req, res) => void res.json({ backups: await listBackups(s.backupsDir) })));
  const backupFile = (id: string) => {
    if (!BACKUP_ID_RE.test(id)) throw new HttpError(400, 'Invalid backup id.');
    return path.join(s.backupsDir, `${id}.json`);
  };
  r.get('/backups/:id/download', h(async (req, res) => {
    const file = backupFile(String(req.params.id));
    let data: Buffer;
    try {
      data = await readFile(file);
    } catch {
      throw new HttpError(404, 'Backup not found.');
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(file)}"`);
    res.send(data);
  }));
  r.delete('/backups/:id', h(async (req, res) => {
    const file = backupFile(String(req.params.id));
    try {
      await stat(file);
    } catch {
      throw new HttpError(404, 'Backup not found.');
    }
    await rm(file, { force: true });
    res.status(204).end();
  }));
  r.post('/backups/:id/restore', h(async (req, res) => {
    const body = req.body ?? {};
    const parsed = await parsedFromRequest(s, { backupId: String(req.params.id) });
    res.json(await applyImport(s, parsed, { strategy: body.strategy ?? 'replace', replaceWorkspace: body.replaceWorkspace === true, confirm: body.confirm }, hooks));
  }));
  return r;
}
