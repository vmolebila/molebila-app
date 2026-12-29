import { readFile, readdir, rm, rmdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { LocalFileStorageProvider } from './localProvider.js';
import { SCHEMA_VERSION } from './migrations.js';
import type { SqliteStorageProvider, SqlUsers } from './sqliteProvider.js';
import { FileTextStore, type TextStore } from './textStore.js';
import { isUserId } from './ids.js';
import type { Obj, WorkName } from './types.js';
export interface ImportReport {
  users: number;
  collections: number;
  environments: number;
  /** Files of the per-app stores (logs, Task, Secrets, ...) moved into the database. */
  files: number;
  /** Problems that kept a user or a file in place. The data stays on disk and the next start retries. */
  warnings: string[];
}
const USER_FILES = ['profile.json', 'auth.json', 'preferences.json', 'workspace.json', 'globals.json'];
async function exists(dir: string): Promise<boolean> {
  try {
    await readdir(dir);
    return true;
  } catch {
    return false;
  }
}
/**
 * One-time move of the old JSON layout (`users/<id>/profile.json`, `collections/*.json`, ...) into
 * SQLite. Each user is copied inside one transaction, read back and compared, and only then are the
 * JSON files of that user deleted. Anything that cannot be copied stays on disk untouched.
 * Folders that still hold other data (logs, secrets, task, ...) are not touched.
 */
export async function importLocalIntoSqlite(sql: SqliteStorageProvider): Promise<ImportReport | null> {
  if (!(await exists(path.join(sql.root, 'users')))) return null;
  const legacy = new LocalFileStorageProvider({ dataDir: sql.root, maxDocBytes: sql.maxDocBytes });
  const ids = await legacy.users.listIds();
  const report: ImportReport = { users: 0, collections: 0, environments: 0, files: 0, warnings: [] };
  const sqlUsers = sql.users as SqlUsers;
  let touched = false;
  for (const id of ids) {
    let profile;
    try {
      profile = await legacy.users.get(id);
    } catch (e) {
      report.warnings.push(`User ${id}: profile unreadable (${(e as Error).message}); left on disk.`);
      continue;
    }
    if (!profile) continue; // a folder without profile.json holds no account data
    touched = true;
    if (sql.userExists(id) || (await sql.users.findIdByEmail(profile.email))) {
      report.warnings.push(`User ${id}: already present in ${path.basename(sql.dbFile)}; JSON files left on disk.`);
      continue;
    }
    try {
      const [auth, prefs, ws, globals, cols, envs] = await Promise.all([
        legacy.auth.get(id),
        legacy.preferences.get(id),
        legacy.workspace.get(id),
        legacy.environments.getGlobals(id),
        legacy.collections.list(id),
        legacy.environments.list(id),
      ]);
      for (const w of [...cols.warnings, ...envs.warnings]) report.warnings.push(`User ${id}: ${w}`);
      const docs = [
        ...cols.items.map((i) => ({ kind: 'collection' as const, ...i })),
        ...envs.items.map((i) => ({ kind: 'environment' as const, ...i })),
      ];
      const w = (obj: Obj) => JSON.stringify(obj);
      sql.tx(() => {
        sqlUsers.insert(profile);
        sql.putUserDoc(id, 'auth', w({ ...auth, schemaVersion: SCHEMA_VERSION }));
        if (prefs) sql.putUserDoc(id, 'preferences', w({ schemaVersion: SCHEMA_VERSION, settings: prefs }));
        if (ws) sql.putUserDoc(id, 'workspace', w({ schemaVersion: SCHEMA_VERSION, snapshot: ws }));
        if (globals) sql.putUserDoc(id, 'globals', w({ schemaVersion: SCHEMA_VERSION, environment: globals }));
        for (const d of docs) (d.kind === 'collection' ? sql.collections : sql.environments).putSync(id, d.id, String(d.doc.info?.name ?? d.doc.name ?? ''), JSON.stringify(d.doc));
      });
      // read back and compare before anything is deleted
      const same =
        isDeepStrictEqual(await sql.users.get(id), profile) &&
        isDeepStrictEqual(await sql.preferences.get(id), prefs) &&
        isDeepStrictEqual(await sql.workspace.get(id), ws) &&
        isDeepStrictEqual(await sql.environments.getGlobals(id), globals) &&
        (await Promise.all(docs.map(async (d) => isDeepStrictEqual(await (d.kind === 'collection' ? sql.collections : sql.environments).get(id, d.id), d.doc)))).every(Boolean);
      if (!same) {
        sql.tx(() => void sql.db.prepare('DELETE FROM users WHERE id = ?').run(id));
        report.warnings.push(`User ${id}: copy did not match the JSON files; nothing deleted, will retry next start.`);
        continue;
      }
      // verified: the data is safe in SQLite from here on. A failure below only leaves extra files behind.
      report.users++;
      report.collections += cols.items.length;
      report.environments += envs.items.length;
      try {
        for (const d of docs) await (d.kind === 'collection' ? legacy.collections : legacy.environments).delete(id, d.id);
        for (const f of USER_FILES) await rm(legacy.userFile(id, f), { force: true });
        for (const sub of ['collections', 'environments']) await rmdir(legacy.userFile(id, sub)).catch(() => {}); // only when empty
      } catch (e) {
        report.warnings.push(`User ${id}: imported, but old JSON files could not all be deleted: ${(e as Error).message}`);
      }
    } catch (e) {
      report.warnings.push(`User ${id}: ${(e as Error).message}; left on disk.`);
      sql.tx(() => void sql.db.prepare('DELETE FROM users WHERE id = ?').run(id));
    }
  }
  if (!touched) return null;
  // system files of the old layout
  if (report.warnings.length === 0) {
    await rm(legacy.indexFile, { force: true });
    await rm(path.join(legacy.systemDir, 'schema-version.json'), { force: true });
    await rmdir(legacy.systemDir).catch(() => {});
  }
  return report;
}

export const WORK_NAMES: WorkName[] = ['logs', 'backups', 'secrets', 'code-review', 'litedba', 'task', 'inspector'];
const utf8 = new TextDecoder('utf-8', { fatal: true });
/** Remove `dir` and any empty folders below it. Stops at the first file. */
async function pruneEmpty(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const n of names) await pruneEmpty(path.join(dir, n));
  await rmdir(dir).catch(() => {});
}

/**
 * Copy every text file under `dir` into `target`, read it back, and delete the file only when the copy
 * is equal. Non-text files and files that differ from an existing copy stay where they are.
 */
export async function moveFilesIntoStore(dir: string, target: TextStore, report: ImportReport, label: string): Promise<void> {
  const files = new FileTextStore(dir);
  const entries = await files.list();
  for (const e of entries) {
    try {
      const buf = await readFile(path.join(dir, ...e.name.split('/')));
      let text: string;
      try {
        text = utf8.decode(buf);
      } catch {
        report.warnings.push(`${label}/${e.name}: not text; left on disk.`);
        continue;
      }
      const existing = await target.get(e.name);
      if (existing !== undefined && existing !== text) {
        report.warnings.push(`${label}/${e.name}: differs from the copy in the database; left on disk.`);
        continue;
      }
      if (existing === undefined) await target.put(e.name, text);
      if ((await target.get(e.name)) !== text) {
        await target.remove(e.name);
        report.warnings.push(`${label}/${e.name}: copy did not match; left on disk.`);
        continue;
      }
      await files.remove(e.name);
      report.files++;
    } catch (err) {
      report.warnings.push(`${label}/${e.name}: ${(err as Error).message}; left on disk.`);
    }
  }
  await pruneEmpty(dir);
}
/**
 * One-time move of the per-app files (`users/<id>/{logs,backups,secrets,code-review,litedba,task,inspector}/**`)
 * into the database. A file is deleted only after the stored copy is read back and equal. Files that
 * are not UTF-8 text (for example an old `litedba.sqlite`) are left where they are.
 */
export async function importWorkFiles(sql: SqliteStorageProvider, report: ImportReport): Promise<void> {
  const usersDir = path.join(sql.root, 'users');
  let ids: string[];
  try {
    ids = (await readdir(usersDir)).filter(isUserId);
  } catch {
    return;
  }
  for (const id of ids) {
    if (!sql.userExists(id)) continue; // that user was not imported; keep everything together
    for (const name of WORK_NAMES) {
      await moveFilesIntoStore(path.join(usersDir, id, name), sql.textStore(id, name), report, `${id}/${name}`);
    }
  }
  // user folders that are now empty
  for (const id of ids) await rmdir(path.join(usersDir, id)).catch(() => {});
  await rmdir(usersDir).catch(() => {});
}
