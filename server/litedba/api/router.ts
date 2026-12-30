import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { DEFAULT_PROJECT_ID, type DbConnection, type DbConnectionInput, type SqlQueryRequest } from '../../../shared/litedba.js';
import { HttpError } from '../../fsutil.js';
import { getDriver, isWriteSql } from '../drivers/index.js';
import type { NavigatorCategory } from '../drivers/types.js';
import { importRoutes } from '../import/dbeaver/routes.js';
import type { LiteDbaJsonStore } from '../storage/jsonStore.js';
import { redactSecrets } from '../storage/vault.js';

const activeQueries = new Map<string, AbortController>();

function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

/** Project id from `?projectId=` or the body; the default project when absent. Unknown ids -> 404. */
function projectOf(store: LiteDbaJsonStore, v: unknown): string {
  const id = typeof v === 'string' && v ? v : DEFAULT_PROJECT_ID;
  if (!store.hasProject(id)) throw new HttpError(404, 'Project not found.');
  return id;
}

export function liteDbaRouter(store: LiteDbaJsonStore): Router {
  const router = Router();

  // --- Projects ---
  router.get('/projects', (_req, res) => {
    res.json({ projects: store.listProjects(), ...(store.warning ? { warning: store.warning } : {}) });
  });
  router.post(
    '/projects',
    asyncHandler(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      res.status(201).json({ project: await store.createProject(name) });
    }),
  );
  router.put(
    '/projects/:id',
    asyncHandler(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      res.json({ project: await store.renameProject(String(req.params.id), name) });
    }),
  );
  router.delete(
    '/projects/:id',
    asyncHandler(async (req, res) => {
      await store.deleteProject(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // --- Folders ---
  router.get('/folders', (req, res) => {
    res.json({ folders: store.listFolders(projectOf(store, req.query.projectId)) });
  });
  router.post(
    '/folders',
    asyncHandler(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) {
        res.status(400).json({ error: 'Folder name is required.' });
        return;
      }
      const parentId = typeof req.body?.parentId === 'string' ? req.body.parentId : null;
      res.status(201).json({ folder: await store.createFolder(name, parentId, projectOf(store, req.body?.projectId)) });
    }),
  );
  router.delete(
    '/folders/:id',
    asyncHandler(async (req, res) => {
      await store.deleteFolder(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // --- Connections ---
  router.get('/connections', (req, res) => {
    res.json({ connections: store.listConnections(projectOf(store, req.query.projectId)) });
  });
  router.post(
    '/connections',
    asyncHandler(async (req, res) => {
      const body = req.body as DbConnectionInput;
      if (!body?.name?.trim() || !body?.driver) {
        res.status(400).json({ error: 'Connection name and driver are required.' });
        return;
      }
      const connection = await store.createConnection({ ...body, projectId: projectOf(store, body.projectId) });
      res.status(201).json({ connection });
    }),
  );
  router.put(
    '/connections/:id',
    asyncHandler(async (req, res) => {
      // Moving a connection between projects is not supported; `projectId` in the body is ignored.
      const { projectId: _ignored, ...patch } = (req.body ?? {}) as Partial<DbConnectionInput>;
      const updated = await store.updateConnection(String(req.params.id), patch);
      if (!updated) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      res.json({ connection: updated });
    }),
  );
  router.post(
    '/connections/:id/duplicate',
    asyncHandler(async (req, res) => {
      const dup = await store.duplicateConnection(String(req.params.id));
      if (!dup) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      res.status(201).json({ connection: dup });
    }),
  );
  router.delete(
    '/connections/:id',
    asyncHandler(async (req, res) => {
      await store.deleteConnection(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  /** An unsaved connection payload (the form in the dialog) as a temporary connection; stored secrets fill in what the form leaves blank. */
  const tempConnection = (body: DbConnectionInput & { id?: string }) => {
    let secrets = {
      password: body.password,
      sshPassword: body.ssh?.password,
      sshPrivateKey: body.ssh?.privateKey,
      sshPassphrase: body.ssh?.passphrase,
    };
    if (body.id) {
      const existing = store.getConnectionWithSecrets(body.id);
      if (existing) {
        secrets = {
          password: body.password || existing.secrets.password,
          sshPassword: body.ssh?.password || existing.secrets.sshPassword,
          sshPrivateKey: body.ssh?.privateKey || existing.secrets.sshPrivateKey,
          sshPassphrase: body.ssh?.passphrase || existing.secrets.sshPassphrase,
        };
      }
    }
    const conn: DbConnection = {
      id: body.id || 'test',
      projectId: 'default',
      folderId: null,
      name: body.name || 'Test',
      driver: body.driver,
      envType: body.envType || 'dev',
      confirmBeforeWrite: Boolean(body.confirmBeforeWrite),
      readOnly: Boolean(body.readOnly),
      host: body.host,
      port: body.port,
      database: body.database,
      username: body.username,
      hasPassword: Boolean(secrets.password),
      ssl: body.ssl,
      ssh: body.ssh,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    return { conn, secrets };
  };
  // Test unsaved connection payload (or fallback to stored secrets if id provided)
  router.post(
    '/connections/test',
    asyncHandler(async (req, res) => {
      const { conn, secrets } = tempConnection(req.body as DbConnectionInput & { id?: string });
      res.json(await getDriver(conn.driver).testConnection(conn, secrets));
    }),
  );
  // Database names on the server of an unsaved connection form (the "Load databases" button).
  router.post(
    '/connections/databases',
    asyncHandler(async (req, res) => {
      const { conn, secrets } = tempConnection(req.body as DbConnectionInput & { id?: string });
      if (conn.driver !== 'postgresql' && conn.driver !== 'mysql') {
        res.status(400).json({ error: 'Only PostgreSQL and MySQL connections have a list of databases.' });
        return;
      }
      try {
        const nodes = await getDriver(conn.driver).listDatabases(conn, secrets);
        res.json({ databases: nodes.map((n) => n.name) });
      } catch (err) {
        res.status(400).json({ error: redactSecrets(err instanceof Error ? err.message : String(err), secrets) });
      }
    }),
  );
  router.post(
    '/connections/:id/test',
    asyncHandler(async (req, res) => {
      const found = store.getConnectionWithSecrets(String(req.params.id));
      if (!found) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      const driver = getDriver(found.connection.driver);
      const result = await driver.testConnection(found.connection, found.secrets);
      res.json(result);
    }),
  );

  // --- Lazy Navigator ---
  router.get(
    '/connections/:id/navigator',
    asyncHandler(async (req, res) => {
      const found = store.getConnectionWithSecrets(String(req.params.id));
      if (!found) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      if (found.connection.disabled || found.connection.driver === 'unsupported') {
        res.status(400).json({ error: 'Connection driver is unsupported or disabled.' });
        return;
      }
      const driver = getDriver(found.connection.driver);
      const level = String(req.query.level || 'databases');
      const database = typeof req.query.database === 'string' ? req.query.database : '';
      const schema = typeof req.query.schema === 'string' ? req.query.schema : 'public';
      const category = (typeof req.query.category === 'string' ? req.query.category : 'tables') as NavigatorCategory;

      if (level === 'databases') {
        const nodes = await driver.listDatabases(found.connection, found.secrets);
        res.json({ nodes });
        return;
      }
      if (level === 'schemas') {
        const nodes = await driver.listSchemas(found.connection, found.secrets, database);
        res.json({ nodes });
        return;
      }
      if (level === 'items') {
        const nodes = await driver.listCategoryItems(found.connection, found.secrets, database, schema, category);
        res.json({ nodes });
        return;
      }
      res.status(400).json({ error: 'Invalid navigator level.' });
    }),
  );

  router.get(
    '/connections/:id/autocomplete',
    asyncHandler(async (req, res) => {
      const found = store.getConnectionWithSecrets(String(req.params.id));
      if (!found) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      const driver = getDriver(found.connection.driver);
      const database = typeof req.query.database === 'string' ? req.query.database : undefined;
      const schema = await driver.getAutocompleteSchema(found.connection, found.secrets, database);
      res.json(schema);
    }),
  );

  // --- SQL Execution + Cancel ---
  router.post(
    '/query',
    asyncHandler(async (req, res) => {
      const body = req.body as SqlQueryRequest;
      if (!body?.connectionId || !body?.sql?.trim()) {
        res.status(400).json({ error: 'connectionId and sql are required.' });
        return;
      }
      const found = store.getConnectionWithSecrets(body.connectionId);
      if (!found) {
        res.status(404).json({ error: 'Connection not found.' });
        return;
      }
      const { connection, secrets } = found;
      if (connection.disabled || connection.driver === 'unsupported') {
        res.status(400).json({ error: 'Cannot run query on unsupported/disabled connection.' });
        return;
      }

      const writeOp = !body.explain && isWriteSql(body.sql);
      if (connection.readOnly && writeOp) {
        res.status(403).json({ error: 'Connection is in Read-Only mode. Write queries are blocked.' });
        return;
      }
      if (connection.confirmBeforeWrite && writeOp && !body.confirmProdWrite) {
        res.status(409).json({
          error: 'Confirmation required before executing write query on this connection.',
          requiresConfirmation: true,
        });
        return;
      }

      const queryId = body.queryId || randomUUID();
      const controller = new AbortController();
      activeQueries.set(queryId, controller);

      const start = Date.now();
      try {
        const driver = getDriver(connection.driver);
        const result = await driver.executeQuery(
          connection,
          secrets,
          { ...body, queryId },
          controller.signal,
        );
        await store.addHistory({
          projectId: connection.projectId,
          connectionId: connection.id,
          connectionName: connection.name,
          sql: body.sql,
          durationMs: result.durationMs,
          rowCount: result.rowCount,
          status: 'ok',
        });
        res.json(result);
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
        const status = controller.signal.aborted ? 'cancelled' : 'error';
        await store.addHistory({
          projectId: connection.projectId,
          connectionId: connection.id,
          connectionName: connection.name,
          sql: body.sql,
          durationMs: Date.now() - start,
          rowCount: 0,
          status,
          error: msg,
        });
        res.status(controller.signal.aborted ? 499 : 400).json({ error: msg, queryId });
      } finally {
        activeQueries.delete(queryId);
      }
    }),
  );

  router.post('/query/:queryId/cancel', (req, res) => {
    const queryId = String(req.params.queryId);
    const controller = activeQueries.get(queryId);
    if (!controller) {
      res.status(404).json({ error: 'Query is not active.' });
      return;
    }
    controller.abort();
    res.json({ ok: true, queryId });
  });


  // --- Saved Scripts ---
  router.get('/scripts', (req, res) => {
    res.json({ scripts: store.listScripts(projectOf(store, req.query.projectId)) });
  });
  router.post(
    '/scripts',
    asyncHandler(async (req, res) => {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
      if (!name) {
        res.status(400).json({ error: 'Script name is required.' });
        return;
      }
      const script = await store.saveScript({
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        projectId: projectOf(store, req.body?.projectId),
        folderPath: typeof req.body?.folderPath === 'string' ? req.body.folderPath : '',
        name,
        connectionId: typeof req.body?.connectionId === 'string' ? req.body.connectionId : null,
        sql,
      });
      res.status(201).json({ script });
    }),
  );
  router.delete(
    '/scripts/:id',
    asyncHandler(async (req, res) => {
      await store.deleteScript(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // --- Query History ---
  router.get('/history', (req, res) => {
    res.json({ history: store.listHistory(projectOf(store, req.query.projectId)) });
  });

  // --- DBeaver import ---
  router.use('/import/dbeaver', importRoutes(store));

  // Redact any uncaught error from this router
  router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    res.status(err instanceof HttpError ? err.status : 500).json({ error: msg });
  });

  return router;
}
