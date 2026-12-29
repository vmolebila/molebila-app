import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, writeSync } from 'node:fs';
import { appendFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../fsutil.js';
import { atomicWriteFile } from './atomic.js';
export interface TextEntry {
  /** Relative name, `/` separated, e.g. `projects/p1/project.json`. */
  name: string;
  size: number;
  mtimeMs: number;
}
/**
 * A small named-text store: what the per-app stores (Task, Secrets, Code Review, Lite DBA, Inspector,
 * logs, import backups) need instead of touching the file system. Names are relative paths.
 * Two backends: `FileTextStore` (a folder) and `SqliteTextStore` (rows in `molebila.db`).
 */
export interface TextStore {
  get(name: string): Promise<string | undefined>;
  put(name: string, text: string): Promise<void>;
  append(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
  /** Every entry whose name starts with `prefix`, sorted by name. */
  list(prefix?: string): Promise<TextEntry[]>;
  /** Synchronous variants for stores that load their data when they are constructed. */
  getSync(name: string): string | undefined;
  putSync(name: string, text: string): void;
  removeSync(name: string): void;
  listSync(prefix?: string): TextEntry[];
}
const NAME_RE = /^[^\0\\]+$/;
/** Reject names that are absolute, empty, or climb out of the store. */
export function checkName(name: string): string {
  if (!name || !NAME_RE.test(name) || name.startsWith('/') || name.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw new HttpError(400, 'Invalid storage name.');
  }
  return name;
}
const byName = (a: TextEntry, b: TextEntry) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
// ---------------- folder backend ----------------
export class FileTextStore implements TextStore {
  readonly root: string;
  constructor(dir: string) {
    this.root = path.resolve(dir);
  }
  private file(name: string): string {
    return path.join(this.root, ...checkName(name).split('/'));
  }
  async get(name: string): Promise<string | undefined> {
    try {
      return await readFile(this.file(name), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }
  async put(name: string, text: string): Promise<void> {
    await atomicWriteFile(this.file(name), text);
  }
  async append(name: string, text: string): Promise<void> {
    const f = this.file(name);
    await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
    await appendFile(f, text, 'utf8');
  }
  async remove(name: string): Promise<void> {
    await rm(this.file(name), { force: true });
    this.pruneParents(name);
  }
  /** Remove folders left empty by a delete (a database has no folders, so neither should we). */
  private pruneParents(name: string): void {
    let dir = path.dirname(this.file(name));
    while (dir !== this.root && dir.startsWith(this.root + path.sep)) {
      try {
        rmdirSync(dir);
      } catch {
        return; // not empty
      }
      dir = path.dirname(dir);
    }
  }
  async list(prefix = ''): Promise<TextEntry[]> {
    const out: TextEntry[] = [];
    const walk = async (rel: string) => {
      let names: string[];
      try {
        names = await readdir(path.join(this.root, rel));
      } catch {
        return;
      }
      for (const n of names) {
        if (n.endsWith('.tmp')) continue;
        const r = rel ? `${rel}/${n}` : n;
        const st = await stat(path.join(this.root, r)).catch(() => null);
        if (!st) continue;
        if (st.isDirectory()) await walk(r);
        else if (r.startsWith(prefix)) out.push({ name: r, size: st.size, mtimeMs: st.mtimeMs });
      }
    };
    await walk('');
    return out.sort(byName);
  }
  getSync(name: string): string | undefined {
    try {
      return readFileSync(this.file(name), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }
  putSync(name: string, text: string): void {
    const f = this.file(name);
    mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = path.join(path.dirname(f), `.${path.basename(f)}.${randomBytes(6).toString('hex')}.tmp`);
    try {
      const fd = openSync(tmp, 'w', 0o600);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, f);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }
  removeSync(name: string): void {
    rmSync(this.file(name), { force: true });
    this.pruneParents(name);
  }
  listSync(prefix = ''): TextEntry[] {
    const out: TextEntry[] = [];
    const walk = (rel: string) => {
      let names: string[];
      try {
        names = readdirSync(path.join(this.root, rel));
      } catch {
        return;
      }
      for (const n of names) {
        if (n.endsWith('.tmp')) continue;
        const r = rel ? `${rel}/${n}` : n;
        let st;
        try {
          st = statSync(path.join(this.root, r));
        } catch {
          continue;
        }
        if (st.isDirectory()) walk(r);
        else if (r.startsWith(prefix)) out.push({ name: r, size: st.size, mtimeMs: st.mtimeMs });
      }
    };
    walk('');
    return out.sort(byName);
  }
  /** Used by tests of the old file layout. */
  appendSync(name: string, text: string): void {
    const f = this.file(name);
    mkdirSync(path.dirname(f), { recursive: true });
    appendFileSync(f, text, 'utf8');
  }
}
// ---------------- SQLite backend ----------------
export const KV_SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (
  scope TEXT NOT NULL,
  ns TEXT NOT NULL,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (scope, ns, name)
) WITHOUT ROWID;
`;
/** One namespace (`ns`, e.g. "task") of one scope (a user id) in the shared database. */
export class SqliteTextStore implements TextStore {
  constructor(private db: () => DatabaseSync, readonly scope: string, readonly ns: string) {}
  async get(name: string): Promise<string | undefined> {
    return this.getSync(name);
  }
  async put(name: string, text: string): Promise<void> {
    this.putSync(name, text);
  }
  async append(name: string, text: string): Promise<void> {
    checkName(name);
    this.db()
      .prepare('INSERT INTO kv (scope, ns, name, text, updated_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, ns, name) DO UPDATE SET text = text || excluded.text, updated_ms = excluded.updated_ms')
      .run(this.scope, this.ns, name, text, Date.now());
  }
  async remove(name: string): Promise<void> {
    this.removeSync(name);
  }
  async list(prefix = ''): Promise<TextEntry[]> {
    return this.listSync(prefix);
  }
  getSync(name: string): string | undefined {
    checkName(name);
    const r = this.db().prepare('SELECT text FROM kv WHERE scope = ? AND ns = ? AND name = ?').get(this.scope, this.ns, name) as { text: string } | undefined;
    return r?.text;
  }
  putSync(name: string, text: string): void {
    checkName(name);
    this.db()
      .prepare('INSERT INTO kv (scope, ns, name, text, updated_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, ns, name) DO UPDATE SET text = excluded.text, updated_ms = excluded.updated_ms')
      .run(this.scope, this.ns, name, text, Date.now());
  }
  removeSync(name: string): void {
    checkName(name);
    this.db().prepare('DELETE FROM kv WHERE scope = ? AND ns = ? AND name = ?').run(this.scope, this.ns, name);
  }
  listSync(prefix = ''): TextEntry[] {
    const rows = this.db()
      .prepare("SELECT name, length(CAST(text AS BLOB)) AS size, updated_ms FROM kv WHERE scope = ? AND ns = ? AND substr(name, 1, ?) = ? ORDER BY name")
      .all(this.scope, this.ns, prefix.length, prefix) as { name: string; size: number; updated_ms: number }[];
    return rows.map((r) => ({ name: r.name, size: Number(r.size), mtimeMs: Number(r.updated_ms) }));
  }
}
/** Accept a folder (tests, old layout) or a ready store. */
export const asTextStore = (v: string | TextStore): TextStore => (typeof v === 'string' ? new FileTextStore(v) : v);
