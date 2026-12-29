import express, { type NextFunction, type Request, type Response } from 'express';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { CollectionStore } from './collections.js';
import { EnvironmentStore } from './environments.js';
import { HttpError } from './fsutil.js';
import { makeLocalOnly, mountTail } from './app.js';
import { migrateLegacy } from './legacyMigration.js';
import { moveFilesIntoStore, WORK_NAMES, type ImportReport } from './storage/importLocal.js';
import { SqliteStorageProvider } from './storage/sqliteProvider.js';
import { createUserScope } from './userScope.js';
/** The one implicit account of the no-login mode. */
export const LOCAL_USER_EMAIL = 'local@molebila.local';
export interface SingleUserOptions {
  /** Data root: `molebila.db` lives here, and old single-user files are imported from here. */
  dataRoot: string;
  staticDir?: string;
  maxDocBytes?: number;
}
/**
 * Old single-user layout (`<root>/collections`, `environments`, `settings.json`, `workspace.json`, `logs/`,
 * `secrets/`, `task/`, ...) -> the local user in SQLite. Everything is copied and compared first; the files
 * are deleted only when nothing was skipped.
 */
export async function importSingleUserFiles(storage: SqliteStorageProvider, userId: string, root: string): Promise<ImportReport> {
  const report: ImportReport = { users: 0, collections: 0, environments: 0, files: 0, warnings: [] };
  const legacy = await migrateLegacy(storage, userId, root);
  report.collections = legacy.collections;
  report.environments = legacy.environments;
  report.warnings.push(...legacy.warnings);
  // verify that every legacy document is now in the database
  let verified = legacy.warnings.length === 0;
  const cols = await new CollectionStore(path.join(root, 'collections')).list().catch(() => ({ collections: [] as any[], warnings: [] as string[] }));
  for (const c of cols.collections) if (!(await storage.collections.exists(userId, String(c.info._postman_id)))) verified = false;
  const envs = await new EnvironmentStore(path.join(root, 'environments')).list().catch(() => ({ environments: [] as any[], warnings: [] as string[] }));
  for (const e of envs.environments) if (!(await storage.environments.exists(userId, String(e.id)))) verified = false;
  if (verified) {
    for (const f of ['collections', 'environments']) await rm(path.join(root, f), { recursive: true, force: true });
    for (const f of ['settings.json', 'workspace.json']) await rm(path.join(root, f), { force: true });
  } else if (cols.collections.length || envs.environments.length || legacy.warnings.length) {
    report.warnings.push('Old collection/environment files were kept because something could not be copied.');
  }
  for (const name of WORK_NAMES) await moveFilesIntoStore(path.join(root, name), storage.textStore(userId, name), report, name);
  return report;
}
/** The no-login app: same routes as one user of the multi-user app, stored in SQLite. */
export async function createSingleUserApp(opts: SingleUserOptions) {
  const root = path.resolve(opts.dataRoot);
  const storage = new SqliteStorageProvider({ dataDir: root, maxDocBytes: opts.maxDocBytes });
  await storage.init();
  const userId = (await storage.users.findIdByEmail(LOCAL_USER_EMAIL)) ?? (await storage.users.create({ name: 'Local user', email: LOCAL_USER_EMAIL, phoneNo: '+000000000', expertise: 'local' }))!.id;
  const report = await importSingleUserFiles(storage, userId, root);
  if (report.collections || report.environments || report.files) {
    console.log(`[molebila] Moved ${report.collections} collection(s), ${report.environments} environment(s) and ${report.files} app file(s) from the old data folders into molebila.db.`);
  }
  for (const w of report.warnings) console.warn(`[molebila] import: ${w}`);
  const scope = createUserScope(storage, userId);
  const localOnly = makeLocalOnly();
  const app = express();
  app.disable('x-powered-by');
  app.get('/api/health', (_req, res) => void res.json({ ok: true, name: 'molebila' }));
  app.use('/api', localOnly);
  app.use('/api/data', express.json({ limit: '70mb' }));
  app.use('/api/litedba/import', express.json({ limit: '36mb' }));
  app.use('/api', express.json({ limit: '25mb' }));
  app.use('/api', scope.router);
  mountTail(app, opts.staticDir);
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error('[molebila] unhandled error', (err as Error)?.message);
    res.status(500).json({ error: 'Internal error.' });
  });
  return { app, storage, userId };
}
