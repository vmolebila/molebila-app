import { copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { HttpError, atomicWriteJson } from './fsutil.js';

export interface LoggingSettings {
  enabled: boolean;
  maxEntries: number;
  maxBytes: number;
  storeSensitive: boolean;
}
export interface AppSettings {
  /** 2: request logs keep real values by default (1 redacted them). */
  version: 2;
  /** autoRevealActiveRequest: missing = ON. */
  general: { autoSaveToCollection?: boolean; autoRevealActiveRequest?: boolean; [k: string]: unknown };
  logging: LoggingSettings;
  [k: string]: unknown;
}

/** The request log keeps at most this many entries; the oldest are removed when a new request is logged. */
export const MAX_LOG_ENTRIES = 100;
export const DEFAULT_LOGGING: LoggingSettings = { enabled: true, maxEntries: MAX_LOG_ENTRIES, maxBytes: 20 * 1024 * 1024, storeSensitive: true };
export const LIMITS = { maxEntries: [1, MAX_LOG_ENTRIES], maxBytes: [64 * 1024, 1024 * 1024 * 1024] } as const;

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function defaults(): AppSettings {
  return { version: 2, general: {}, logging: { ...DEFAULT_LOGGING } };
}

/** Deep merge `patch` into `base` key by key (objects merged, other values replaced). */
export function mergeSettings(base: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = isObj(v) && isObj(base[k]) ? mergeSettings(base[k], v) : v;
  }
  return out;
}

/** Validate + normalize. Unknown keys are preserved; known keys must have the right types. */
export function normalizeSettings(input: unknown): { ok: true; settings: AppSettings } | { ok: false; error: string } {
  if (!isObj(input)) return { ok: false, error: 'Settings must be a JSON object.' };
  const legacy = input.version !== 2;
  const s = mergeSettings(defaults(), input) as AppSettings;
  // Settings written before version 2 had "Store sensitive values" off by default. Real values are kept now (the Logs panel hides them behind an eye).
  if (legacy && isObj(s.logging)) s.logging.storeSensitive = true;
  s.version = 2;
  if (!isObj(s.general)) return { ok: false, error: '"general" must be an object.' };
  for (const k of ['autoSaveToCollection', 'autoRevealActiveRequest'] as const) {
    if (s.general[k] !== undefined && typeof s.general[k] !== 'boolean') return { ok: false, error: `"general.${k}" must be a boolean.` };
  }
  const l = s.logging;
  if (!isObj(l)) return { ok: false, error: '"logging" must be an object.' };
  if (typeof l.enabled !== 'boolean' || typeof l.storeSensitive !== 'boolean') return { ok: false, error: '"logging.enabled" and "logging.storeSensitive" must be booleans.' };
  for (const k of ['maxEntries', 'maxBytes'] as const) {
    const n = Number(l[k]);
    if (!Number.isFinite(n)) return { ok: false, error: `"logging.${k}" must be a number.` };
    l[k] = Math.round(Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], n)));
  }
  return { ok: true, settings: s };
}

export class SettingsStore {
  readonly file: string;
  private cache: AppSettings | null = null;
  warning: string | undefined;
  constructor(file: string) {
    this.file = path.resolve(file);
  }

  async get(): Promise<AppSettings> {
    if (this.cache) return structuredClone(this.cache);
    let text: string | null = null;
    try {
      text = await readFile(this.file, 'utf8');
    } catch {
      /* no file yet -> defaults */
    }
    let s = defaults();
    if (text !== null) {
      try {
        const n = normalizeSettings(JSON.parse(text));
        if (!n.ok) throw new Error(n.error);
        s = n.settings;
      } catch (e) {
        this.warning = `settings.json was ignored (${(e as Error).message}); defaults are used. A copy was kept as settings.json.bak.`;
        console.warn(`[molebila] ${this.warning}`);
        await copyFile(this.file, `${this.file}.bak`).catch(() => {});
      }
    }
    this.cache = s;
    return structuredClone(s);
  }

  async update(patch: unknown): Promise<AppSettings> {
    if (!isObj(patch)) throw new HttpError(400, 'Settings must be a JSON object.');
    const n = normalizeSettings(mergeSettings(await this.get(), patch));
    if (!n.ok) throw new HttpError(400, n.error);
    await this.replace(n.settings);
    return structuredClone(n.settings);
  }

  /** Write a full settings object (used by import / rollback). */
  async replace(s: AppSettings): Promise<void> {
    await atomicWriteJson(this.file, s);
    this.cache = structuredClone(s);
    this.warning = undefined;
  }

  async logging(): Promise<LoggingSettings> {
    return (await this.get()).logging;
  }
}

export type SettingsPort = Pick<SettingsStore, 'get' | 'update' | 'replace' | 'logging' | 'warning'>;
export function settingsRouter(store: SettingsPort): Router {
  const r = Router();
  const h = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
    void fn(req, res).catch((e) => res.status(e instanceof HttpError ? e.status : 500).json({ error: e instanceof HttpError ? e.message : 'Internal error while saving settings.' }));
  r.get('/', h(async (_req, res) => {
    const s = await store.get();
    res.json(store.warning ? { ...s, warning: store.warning } : s);
  }));
  r.put('/', h(async (req, res) => void res.json(await store.update(req.body))));
  return r;
}
