import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { HttpError, atomicWriteJson, isValidId } from './fsutil.js';
import { redactEntry, type RedactContext } from './redact.js';
import type { LoggingSettings } from './settings.js';

export const BODY_LIMIT = 256 * 1024;
export const SEGMENT_LINES = 200;
export const PAGE_SIZE = 50;
const SEG_RE = /^seg-(\d{6,})\.jsonl$/;

export type LogSource = 'send' | 'cors-preflight' | 'cors-actual';

export interface LogKV {
  key: string;
  value: string;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  source: LogSource;
  requestName?: string;
  collectionId?: string;
  itemId?: string;
  environmentName?: string;
  method: string;
  rawUrl: string;
  resolvedUrl: string;
  authType: string;
  request: { headers: LogKV[]; body?: string; bodyTruncated?: boolean; bodySize?: number };
  status?: number;
  statusText?: string;
  durationMs: number;
  sizeBytes?: number;
  response?: { headers: LogKV[]; body?: string; truncated?: boolean; binary?: boolean; contentType?: string; size: number };
  error?: { code: string; message: string };
  /** Raw request (with {{variables}}, no credentials) for "Open in new tab" / "Re-send". */
  draft?: Record<string, any>;
  redacted: boolean;
}

export type LogSummary = Omit<LogEntry, 'request' | 'response' | 'draft'> & { contentType?: string };

// ---------- helpers ----------

/** Truncate to `limit` bytes of UTF-8. */
export function truncateText(text: string, limit = BODY_LIMIT): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= limit) return { text, truncated: false };
  return { text: new TextDecoder('utf-8').decode(buf.subarray(0, limit)), truncated: true };
}

const isText = (buf: Buffer): string | null => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
};

export function headerList(h: Record<string, string | string[] | undefined> | LogKV[]): LogKV[] {
  if (Array.isArray(h)) return h.map((x) => ({ key: x.key, value: String(x.value) }));
  const out: LogKV[] = [];
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined) continue;
    for (const one of Array.isArray(v) ? v : [v]) out.push({ key: k, value: String(one) });
  }
  return out;
}

export interface LogInput {
  source: LogSource;
  meta?: { requestName?: unknown; collectionId?: unknown; itemId?: unknown };
  environmentName?: string;
  method: string;
  rawUrl: string;
  resolvedUrl: string;
  authType?: string;
  requestHeaders: LogKV[];
  requestBody?: Buffer | string;
  response?: { status: number; statusText: string; headers: LogKV[]; body: Buffer };
  error?: { code: string; message: string };
  durationMs: number;
  draft?: Record<string, any>;
  redact: RedactContext;
}

const str = (v: unknown, max = 500) => (typeof v === 'string' && v ? v.slice(0, max) : undefined);

/** Build a (not yet redacted) entry from what was sent/received. */
export function buildLogEntry(input: LogInput, now = new Date()): LogEntry {
  const reqBody = input.requestBody === undefined ? undefined : typeof input.requestBody === 'string' ? input.requestBody : (isText(input.requestBody) ?? `[binary ${input.requestBody.length} bytes]`);
  const reqT = reqBody === undefined ? undefined : truncateText(reqBody);
  const e: LogEntry = {
    id: randomUUID(),
    timestamp: now.toISOString(),
    source: input.source,
    requestName: str(input.meta?.requestName),
    collectionId: str(input.meta?.collectionId, 64),
    itemId: str(input.meta?.itemId, 128),
    environmentName: str(input.environmentName),
    method: input.method,
    rawUrl: input.rawUrl,
    resolvedUrl: input.resolvedUrl,
    authType: input.authType ?? 'none',
    request: {
      headers: input.requestHeaders,
      ...(reqT ? { body: reqT.text, bodySize: Buffer.byteLength(reqBody!), ...(reqT.truncated ? { bodyTruncated: true } : {}) } : {}),
    },
    durationMs: Math.round(input.durationMs * 100) / 100,
    draft: input.draft,
    redacted: false,
  };
  if (input.response) {
    const r = input.response;
    const ct = r.headers.find((h) => h.key.toLowerCase() === 'content-type')?.value;
    e.status = r.status;
    e.statusText = r.statusText;
    e.sizeBytes = r.body.length;
    const text = isText(r.body);
    if (text === null) e.response = { headers: r.headers, binary: true, contentType: ct, size: r.body.length };
    else {
      const t = truncateText(text);
      e.response = { headers: r.headers, body: t.text, size: r.body.length, ...(ct ? { contentType: ct } : {}), ...(t.truncated ? { truncated: true } : {}) };
    }
  }
  if (input.error) e.error = { code: input.error.code, message: input.error.message };
  return e;
}

export interface LogFilters {
  q?: string;
  method?: string;
  status?: string;
  source?: string;
  environment?: string;
  since?: number;
}

export function statusClass(e: Pick<LogEntry, 'status' | 'error'>): string {
  if (e.error || !e.status) return 'error';
  return `${Math.floor(e.status / 100)}xx`;
}

export function matchesFilters(e: LogEntry, f: LogFilters): boolean {
  if (f.method && e.method !== f.method.toUpperCase()) return false;
  if (f.status && statusClass(e) !== f.status) return false;
  if (f.source && e.source !== f.source) return false;
  if (f.environment) {
    if (f.environment === '__none__' ? !!e.environmentName : e.environmentName !== f.environment) return false;
  }
  if (f.since && Date.parse(e.timestamp) <= f.since) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = [e.resolvedUrl, e.rawUrl, e.request?.body ?? '', e.response?.body ?? '', e.requestName ?? ''].join('\n').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function summarize(e: LogEntry): LogSummary {
  const { request: _r, response, draft: _d, ...rest } = e;
  return { ...rest, ...(response?.contentType ? { contentType: response.contentType } : {}) };
}

// ---------- store ----------

interface Stored {
  entry: LogEntry;
  seg: string;
  bytes: number;
}

/**
 * JSON Lines log in rotating segments (`seg-000001.jsonl`, 200 lines each).
 * Appends are single writes of one complete line; corrupted lines are skipped on load.
 * All operations are serialized through a queue.
 */
export class LogStore {
  readonly dir: string;
  private items: Stored[] | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  warnings: string[] = [];

  constructor(dir: string, private settings: () => Promise<LoggingSettings>) {
    this.dir = path.resolve(dir);
  }

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async segments(): Promise<string[]> {
    try {
      return (await readdir(this.dir)).filter((n) => SEG_RE.test(n)).sort();
    } catch {
      return [];
    }
  }

  private async load(): Promise<Stored[]> {
    if (this.items) return this.items;
    const items: Stored[] = [];
    this.warnings = [];
    for (const seg of await this.segments()) {
      const file = path.join(this.dir, seg);
      const text = await readFile(file, 'utf8');
      const lines = text.split('\n');
      let bad = 0;
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const e = JSON.parse(line) as LogEntry;
          if (!e || typeof e !== 'object' || typeof e.id !== 'string' || typeof e.timestamp !== 'string' || typeof e.method !== 'string') throw new Error('shape');
          items.push({ entry: e, seg, bytes: Buffer.byteLength(line) + 1 });
        } catch {
          bad++;
        }
      }
      if (bad) {
        const w = `Skipped ${bad} corrupted line${bad > 1 ? 's' : ''} in logs/${seg}.`;
        console.warn(`[molebila] ${w}`);
        this.warnings.push(w);
      }
      // Make sure the next append starts on a fresh line even after a torn write.
      if (text.length && !text.endsWith('\n')) await appendFile(file, '\n');
    }
    items.sort((a, b) => a.entry.timestamp.localeCompare(b.entry.timestamp));
    this.items = items;
    return items;
  }

  private segName(n: number) {
    return `seg-${String(n).padStart(6, '0')}.jsonl`;
  }

  private async currentSegment(items: Stored[]): Promise<string> {
    const segs = await this.segments();
    const last = segs[segs.length - 1];
    if (!last) return this.segName(1);
    const count = items.filter((i) => i.seg === last).length;
    if (count < SEGMENT_LINES) return last;
    return this.segName(Number(SEG_RE.exec(last)![1]) + 1);
  }

  private async rewrite(segs: Set<string>, items: Stored[]) {
    for (const seg of segs) {
      const lines = items.filter((i) => i.seg === seg).map((i) => JSON.stringify(i.entry));
      const file = path.join(this.dir, seg);
      if (lines.length === 0) await rm(file, { force: true });
      else await atomicWriteJson(file, lines.join('\n') + '\n');
    }
  }

  private async prune(items: Stored[], s: LoggingSettings) {
    const touched = new Set<string>();
    let bytes = items.reduce((n, i) => n + i.bytes, 0);
    while (items.length > 0 && (items.length > s.maxEntries || bytes > s.maxBytes)) {
      const old = items.shift()!; // oldest first
      bytes -= old.bytes;
      touched.add(old.seg);
    }
    if (touched.size) await this.rewrite(touched, items);
  }

  /** Persist an already-redacted entry (no-op when logging is disabled). */
  append(entry: LogEntry): Promise<boolean> {
    return this.run(async () => {
      const s = await this.settings();
      if (!s.enabled) return false;
      const items = await this.load();
      await mkdir(this.dir, { recursive: true });
      const seg = await this.currentSegment(items);
      const line = JSON.stringify(entry);
      await appendFile(path.join(this.dir, seg), line + '\n', 'utf8');
      items.push({ entry, seg, bytes: Buffer.byteLength(line) + 1 });
      await this.prune(items, s);
      return true;
    });
  }

  list(f: LogFilters, cursor?: string, limit = PAGE_SIZE): Promise<{ items: LogSummary[]; nextCursor: string | null; total: number; warnings: string[] }> {
    return this.run(async () => {
      const all = (await this.load()).map((i) => i.entry).filter((e) => matchesFilters(e, f)).reverse(); // newest first
      let start = 0;
      if (cursor) {
        const i = all.findIndex((e) => e.id === cursor);
        start = i < 0 ? all.length : i + 1;
      }
      const page = all.slice(start, start + limit);
      const nextCursor = start + limit < all.length && page.length ? page[page.length - 1].id : null;
      return { items: page.map(summarize), nextCursor, total: all.length, warnings: this.warnings };
    });
  }

  all(): Promise<LogEntry[]> {
    return this.run(async () => (await this.load()).map((i) => structuredClone(i.entry)));
  }

  get(id: string): Promise<LogEntry | null> {
    return this.run(async () => (await this.load()).find((i) => i.entry.id === id)?.entry ?? null);
  }

  remove(id: string): Promise<boolean> {
    return this.run(async () => {
      const items = await this.load();
      const i = items.findIndex((x) => x.entry.id === id);
      if (i < 0) return false;
      const [gone] = items.splice(i, 1);
      await this.rewrite(new Set([gone.seg]), items);
      return true;
    });
  }

  clear(): Promise<void> {
    return this.run(async () => {
      for (const seg of await this.segments()) await rm(path.join(this.dir, seg), { force: true });
      this.items = [];
    });
  }

  /** Replace the whole log (import "replace" / rollback). Entries are rewritten into fresh segments. */
  replaceAll(entries: LogEntry[]): Promise<void> {
    return this.run(async () => {
      for (const seg of await this.segments()) await rm(path.join(this.dir, seg), { force: true });
      const sorted = [...entries].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      const items: Stored[] = [];
      if (sorted.length) await mkdir(this.dir, { recursive: true });
      for (let i = 0; i < sorted.length; i += SEGMENT_LINES) {
        const seg = this.segName(i / SEGMENT_LINES + 1);
        const chunk = sorted.slice(i, i + SEGMENT_LINES);
        const lines = chunk.map((e) => JSON.stringify(e));
        await atomicWriteJson(path.join(this.dir, seg), lines.join('\n') + '\n');
        chunk.forEach((e, j) => items.push({ entry: e, seg, bytes: Buffer.byteLength(lines[j]) + 1 }));
      }
      this.items = items;
      await this.prune(items, await this.settings());
    });
  }

  /** Forget the in-memory cache (tests: simulate a server restart). */
  reset() {
    this.items = null;
  }
}

/** Valid log entry for import (shape check only; content is data, never executed). */
export function isLogEntry(v: unknown): v is LogEntry {
  const e = v as LogEntry;
  return !!e && typeof e === 'object' && isValidId(e.id) && typeof e.timestamp === 'string' && !Number.isNaN(Date.parse(e.timestamp)) && typeof e.method === 'string' && typeof e.resolvedUrl === 'string';
}

// ---------- logger used by the proxy and the CORS checker ----------

export type RequestLogger = (input: LogInput) => Promise<void>;

export function makeLogger(store: LogStore, settings: () => Promise<LoggingSettings>): RequestLogger {
  return async (input) => {
    try {
      const s = await settings();
      if (!s.enabled) return;
      const raw = buildLogEntry(input);
      let entry = raw;
      if (!s.storeSensitive) {
        const r = redactEntry(raw, input.redact);
        entry = { ...r.entry, redacted: r.redacted };
      }
      await store.append(entry);
    } catch (e) {
      console.warn('[molebila] could not write request log entry:', (e as Error).message);
    }
  };
}

// ---------- routes ----------

export function logsRouter(store: LogStore): Router {
  const r = Router();
  const h = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
    void fn(req, res).catch((e) => res.status(e instanceof HttpError ? e.status : 500).json({ error: e instanceof HttpError ? e.message : 'Internal error while reading the log.' }));
  const q = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

  r.get('/', h(async (req, res) => {
    const limit = Math.min(200, Math.max(0, Number(req.query.limit ?? PAGE_SIZE) || 0));
    const since = Number(req.query.since);
    res.json(
      await store.list(
        { q: q(req.query.q), method: q(req.query.method), status: q(req.query.status), source: q(req.query.source), environment: q(req.query.environment), since: Number.isFinite(since) && since > 0 ? since : undefined },
        q(req.query.cursor),
        req.query.limit === undefined ? PAGE_SIZE : limit,
      ),
    );
  }));
  r.get('/export', h(async (_req, res) => {
    const all = await store.all();
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="molebila-log-${stamp}.json"`);
    res.send(JSON.stringify(all, null, 2));
  }));
  r.get('/:id', h(async (req, res) => {
    const id = String(req.params.id);
    if (!isValidId(id)) throw new HttpError(400, 'Invalid log id.');
    const e = await store.get(id);
    if (!e) throw new HttpError(404, 'Log entry not found.');
    res.json(e);
  }));
  r.delete('/:id', h(async (req, res) => {
    const id = String(req.params.id);
    if (!isValidId(id)) throw new HttpError(400, 'Invalid log id.');
    if (!(await store.remove(id))) throw new HttpError(404, 'Log entry not found.');
    res.status(204).end();
  }));
  r.delete('/', h(async (_req, res) => {
    await store.clear();
    res.status(204).end();
  }));
  return r;
}
