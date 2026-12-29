import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CollectionStore, collectionsRouter } from './collections.js';
import { corsRouter } from './cors.js';
import { EnvironmentStore, environmentsRouter, globalsRouter } from './environments.js';
import { proxyRouter, type ScopeLoader } from './proxy.js';
import { WorkspaceStore, workspaceRouter } from './workspace.js';
import { SettingsStore, settingsRouter } from './settings.js';
import { LogStore, logsRouter, makeLogger } from './logs.js';
import { dataRouter, type ApplyHooks } from './data.js';
import { SecretStore, secretsRouter } from './secrets.js';
import { CodeReviewStore, codeReviewRouter } from './codeReview.js';
import { LiteDbaJsonStore } from './litedba/storage/jsonStore.js';
import { liteDbaRouter } from './litedba/api/router.js';
import { TaskStore } from './task/store.js';
import { taskRouter } from './task/router.js';
import { taskDeps } from './task/deps.js';
import { InspectorStore } from './inspector/store.js';
import { inspectorRouter } from './inspector/router.js';

export interface AppOptions {
  /** Collections folder. */
  dataDir: string;
  /** Environments folder (default: sibling `environments/` of dataDir). */
  envDir?: string;
  /** Workspace session file (default: sibling `workspace.json` of dataDir). */
  workspaceFile?: string;
  /** Request log folder (default: sibling `logs/` of dataDir). */
  logsDir?: string;
  /** Settings file (default: sibling `settings.json` of dataDir). */
  settingsFile?: string;
  /** Pre-import snapshots (default: sibling `backups/` of dataDir). */
  backupsDir?: string;
  staticDir?: string;
  /** Test-only fault injection for data import. */
  dataHooks?: ApplyHooks;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Protects the local proxy from DNS-rebinding and cross-site calls. `extraHosts` = ALLOWED_HOSTS (multi-user deployments). */
export const makeLocalOnly = (extraHosts: string[] = []) => (req: Request, res: Response, next: NextFunction) => {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  if (!LOCAL_HOSTS.has(host) && !extraHosts.includes(host)) {
    res.status(403).json({ error: 'Forbidden host.' });
    return;
  }
  const origin = req.headers.origin;
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === req.headers.host;
    } catch {}
    if (!ok) {
      res.status(403).json({ error: 'Cross-origin requests to molebila are not allowed.' });
      return;
    }
  }
  next();
};
const localOnly = makeLocalOnly();

/** JSON error handling for `/api`, then the built UI. Shared by single-user and multi-user apps. */
export function mountTail(app: express.Express, staticOpt?: string) {
  app.use('/api', (err: any, _req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON in request body.' });
      return;
    }
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body too large.' });
      return;
    }
    next(err);
  });
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'Not found.' }));

  const staticDir =
    staticOpt ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist');
  if (existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }
}

export function createApp(opts: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  const parent = path.dirname(path.resolve(opts.dataDir));
  const store = new CollectionStore(opts.dataDir);
  const envStore = new EnvironmentStore(opts.envDir ?? path.join(parent, 'environments'));
  const workspace = new WorkspaceStore(opts.workspaceFile ?? path.join(parent, 'workspace.json'));
  const settings = new SettingsStore(opts.settingsFile ?? path.join(parent, 'settings.json'));
  const logs = new LogStore(opts.logsDir ?? path.join(parent, 'logs'), () => settings.logging());
  const logger = makeLogger(logs, () => settings.logging());
  const backupsDir = path.resolve(opts.backupsDir ?? path.join(parent, 'backups'));
  const secretStore = new SecretStore(path.join(parent, 'secrets'));
  const codeReviewStore = new CodeReviewStore(path.join(parent, 'code-review'));
  const liteDbaStore = new LiteDbaJsonStore(path.join(parent, 'litedba'));
  const taskStore = new TaskStore(path.join(parent, 'task'));
  const inspectorStore = new InspectorStore(path.join(parent, 'inspector'));

  // Variables: active environment > collection > globals (resolved server-side by shared/resolver).
  const loadScopes: ScopeLoader = async (body) => {
    const [env, globals, col] = await Promise.all([
      envStore.tryGet(body.environmentId),
      envStore.getGlobals(),
      typeof body.collectionId === 'string' && body.collectionId ? store.get(body.collectionId).catch(() => null) : Promise.resolve(null),
    ]);
    return { environment: env?.values ?? null, globals: globals.values ?? null, collection: col?.variable ?? null, environmentName: env?.name };
  };

  app.get('/api/health', (_req, res) => void res.json({ ok: true, name: 'molebila' }));
  // Data import accepts up to 50 MB of files (base64 in JSON ≈ +34%); parsed before the generic parser.
  app.use('/api/data', localOnly, express.json({ limit: '70mb' }));
  // DBeaver import: up to 25 MB of files as base64 (+34%).
  app.use('/api/litedba/import', localOnly, express.json({ limit: '36mb' }));
  app.use('/api', localOnly, express.json({ limit: '25mb' }));
  app.use('/api/proxy', proxyRouter(loadScopes, logger));
  app.use('/api/cors-check', corsRouter(loadScopes, logger));
  app.use('/api/settings', settingsRouter(settings));
  app.use('/api/logs', logsRouter(logs));
  app.use('/api/data', dataRouter({ collections: store, environments: envStore, settings, workspace, logs, backupsDir }, opts.dataHooks));
  app.use('/api/collections', collectionsRouter(store));
  app.use('/api/environments', environmentsRouter(envStore));
  app.use('/api/globals', globalsRouter(envStore));
  app.use('/api/workspace', workspaceRouter(workspace));
  app.use('/api/secrets', secretsRouter(secretStore));
  app.use('/api/code-review', codeReviewRouter(codeReviewStore));
  app.use('/api/litedba', liteDbaRouter(liteDbaStore));
  app.use('/api/task', taskRouter(taskStore, taskDeps(taskStore)));
  app.use('/api/inspector', inspectorRouter(inspectorStore));

  mountTail(app, opts.staticDir);
  return { app, store, envStore, workspace, settings, logs, backupsDir };
}
