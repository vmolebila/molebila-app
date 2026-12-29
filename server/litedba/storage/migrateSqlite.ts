import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import type { ConnectionFolder, DbDriverType, ConnectionEnvType, LiteDbaProject, QueryHistoryEntry, SavedScript } from '../../../shared/litedba.js';
import type { HistoryFile, ProjectFile, StoredConnection } from './jsonStore.js';
import { redactSecrets } from './vault.js';

export const SQLITE_FILE = 'litedba.sqlite';
const HISTORY_CAP = 500;

export type MigrationResult = { status: 'none' } | { status: 'migrated'; projects: number } | { status: 'failed'; error: string };

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const json = (v: unknown) => (v ? JSON.parse(String(v)) : undefined);

function writeFileAtomicSync(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/** Pure row mapping, same rules as the former SQLite store. */
export function rowsToFiles(rows: { projects: Row[]; folders: Row[]; connections: Row[]; scripts: Row[]; history: Row[] }): Map<string, { project: ProjectFile; history: HistoryFile }> {
  const out = new Map<string, { project: ProjectFile; history: HistoryFile }>();
  for (const r of rows.projects) {
    const project: LiteDbaProject = {
      id: String(r.id),
      name: String(r.name),
      settings: json(r.settings_json) ?? { defaultRowLimit: 500, autoRefreshSec: 5 },
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
    out.set(project.id, { project: { schemaVersion: 1, project, folders: [], connections: [], scripts: [] }, history: { schemaVersion: 1, entries: [] } });
  }
  const get = (pid: unknown) => {
    const f = out.get(String(pid));
    if (!f) throw new Error(`row references unknown project "${String(pid)}"`);
    return f;
  };
  for (const r of rows.folders) {
    const f: ConnectionFolder = { id: String(r.id), projectId: String(r.project_id), parentId: str(r.parent_id) ?? null, name: String(r.name), sortOrder: Number(r.sort_order ?? 0) };
    get(r.project_id).project.folders.push(f);
  }
  for (const r of rows.connections) {
    const c: StoredConnection = {
      id: String(r.id),
      projectId: String(r.project_id),
      folderId: str(r.folder_id) ?? null,
      name: String(r.name),
      driver: String(r.driver) as DbDriverType,
      envType: String(r.env_type) as ConnectionEnvType,
      confirmBeforeWrite: Boolean(r.confirm_before_write),
      readOnly: Boolean(r.read_only),
      disabled: Boolean(r.disabled),
      secretsEnc: str(r.secrets_enc) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
    const optional: Record<string, unknown> = {
      originalDriver: str(r.original_driver),
      color: str(r.color),
      host: str(r.host),
      port: r.port === null || r.port === undefined ? undefined : Number(r.port),
      database: str(r.database_name),
      username: str(r.username),
      ssl: json(r.ssl_json),
      ssh: json(r.ssh_json),
      properties: json(r.properties_json),
      raw: json(r.raw_json),
    };
    for (const [k, v] of Object.entries(optional)) if (v !== undefined && v !== '') (c as Record<string, unknown>)[k] = v;
    get(r.project_id).project.connections.push(c);
  }
  for (const r of rows.scripts) {
    const s: SavedScript = {
      id: String(r.id),
      projectId: String(r.project_id),
      folderPath: String(r.folder_path ?? ''),
      name: String(r.name),
      connectionId: str(r.connection_id) ?? null,
      sql: String(r.sql_text),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
    get(r.project_id).project.scripts.push(s);
  }
  for (const r of rows.history) {
    const h: QueryHistoryEntry = {
      id: String(r.id),
      projectId: String(r.project_id),
      connectionId: String(r.connection_id),
      connectionName: String(r.connection_name),
      sql: String(r.sql_text),
      durationMs: Number(r.duration_ms),
      rowCount: Number(r.row_count),
      status: String(r.status) as QueryHistoryEntry['status'],
      executedAt: Number(r.executed_at),
    };
    if (r.error_text) h.error = String(r.error_text);
    get(r.project_id).history.entries.push(h);
  }
  for (const f of out.values()) f.history.entries = f.history.entries.sort((a, b) => b.executedAt - a.executedAt).slice(0, HISTORY_CAP);
  return out;
}

/**
 * One-time copy of Lite DBA's former SQLite store into JSON files.
 * Runs only when `litedba.sqlite` exists and `projects/` does not. The SQLite file is opened read-only and,
 * after every file was written, renamed (with -wal/-shm) to `*.migrated.bak`. On failure the partial
 * `projects/` folder is removed and the SQLite file is left untouched.
 */
export function migrateSqliteIfNeeded(baseDir: string, projectsDir: string): MigrationResult {
  const dbFile = path.join(baseDir, SQLITE_FILE);
  if (!existsSync(dbFile) || existsSync(projectsDir)) return { status: 'none' };
  try {
    const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) throw new Error('node:sqlite is not available in this Node.js version');
    const db = new sqlite.DatabaseSync(dbFile, { readOnly: true });
    let files: ReturnType<typeof rowsToFiles>;
    try {
      const all = (sql: string) => db.prepare(sql).all() as Row[];
      const has = (t: string) => Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(t));
      const read = (t: string) => (has(t) ? all(`SELECT * FROM ${t}`) : []);
      files = rowsToFiles({ projects: read('projects'), folders: read('folders'), connections: read('connections'), scripts: read('saved_scripts'), history: read('query_history') });
    } finally {
      db.close();
    }
    try {
      for (const [id, f] of files) {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error(`project id "${id}" is not a valid id`);
        writeFileAtomicSync(path.join(projectsDir, id, 'project.json'), `${JSON.stringify(f.project, null, 2)}\n`);
        writeFileAtomicSync(path.join(projectsDir, id, 'history.json'), `${JSON.stringify(f.history, null, 2)}\n`);
      }
    } catch (e) {
      rmSync(projectsDir, { recursive: true, force: true });
      throw e;
    }
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(dbFile + suffix)) renameSync(dbFile + suffix, `${dbFile}${suffix}.migrated.bak`);
    }
    return { status: 'migrated', projects: files.size };
  } catch (e) {
    return { status: 'failed', error: redactSecrets((e as Error).message) };
  }
}
