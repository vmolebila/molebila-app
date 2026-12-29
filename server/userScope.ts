import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { collectionsRouter, type CollectionPort } from './collections.js';
import { corsRouter } from './cors.js';
import { dataRouter } from './data.js';
import { GLOBALS_ID, environmentsRouter, globalsRouter, validateEnvironment, type EnvironmentPort } from './environments.js';
import { HttpError } from './fsutil.js';
import { LogStore, logsRouter, makeLogger } from './logs.js';
import { isValidId, makeCollection, newId, validateCollection } from './postman.js';
import { proxyRouter, type ScopeLoader } from './proxy.js';
import { SecretStore, secretsRouter } from './secrets.js';
import { CodeReviewStore, codeReviewRouter } from './codeReview.js';
import { LiteDbaJsonStore } from './litedba/storage/jsonStore.js';
import { liteDbaRouter } from './litedba/api/router.js';
import { TaskStore } from './task/store.js';
import { taskRouter } from './task/router.js';
import { InspectorStore } from './inspector/store.js';
import { inspectorRouter } from './inspector/router.js';
import { taskDeps } from './task/deps.js';
import { defaults, mergeSettings, normalizeSettings, settingsRouter, type AppSettings, type SettingsPort } from './settings.js';
import type { Obj, StorageProvider } from './storage/types.js';
import { workspaceRouter, type WorkspacePort } from './workspace.js';
import { MAX_WORKSPACE_BYTES, validateSnapshot, type WorkspaceSnapshot } from '../shared/workspace.js';

/**
 * Per-user views over the repositories. They expose the same surface as the single-user stores
 * (`CollectionStore`, `EnvironmentStore`, `SettingsStore`, `WorkspaceStore`) so the existing routers
 * run unchanged. The `userId` is bound at construction from the verified token; no method takes one.
 */

export class UserCollections implements CollectionPort {
  constructor(private storage: StorageProvider, private userId: string) {}
  private get repo() {
    return this.storage.collections;
  }
  private check(id: string) {
    if (!isValidId(id)) throw new HttpError(400, 'Invalid collection id.');
  }
  async exists(id: string) {
    this.check(id);
    return this.repo.exists(this.userId, id);
  }
  async list() {
    const { items, warnings } = await this.repo.list(this.userId);
    const collections: Obj[] = [];
    for (const it of items) {
      const v = validateCollection(it.doc);
      if (!v.ok) {
        warnings.push(`Skipped collection ${it.id}: ${v.error}`);
        continue;
      }
      v.collection.info._postman_id = it.id;
      collections.push(v.collection);
    }
    return { collections, warnings };
  }
  async get(id: string): Promise<Obj> {
    this.check(id);
    const doc = await this.repo.get(this.userId, id);
    if (!doc) throw new HttpError(404, 'Collection not found.');
    const v = validateCollection(doc);
    if (!v.ok) throw new HttpError(422, `Collection file is invalid: ${v.error}`);
    v.collection.info._postman_id = id;
    return v.collection;
  }
  private save(id: string, doc: Obj) {
    return this.repo.put(this.userId, id, String(doc.info?.name ?? ''), doc);
  }
  async create(name: string): Promise<Obj> {
    const doc = makeCollection(name);
    await this.save(doc.info._postman_id, doc);
    return doc;
  }
  async update(id: string, input: unknown): Promise<Obj> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Collection not found.');
    const v = validateCollection(input);
    if (!v.ok) throw new HttpError(400, v.error);
    v.collection.info._postman_id = id;
    await this.save(id, v.collection);
    return v.collection;
  }
  async remove(id: string): Promise<void> {
    this.check(id);
    if (!(await this.repo.delete(this.userId, id))) throw new HttpError(404, 'Collection not found.');
  }
  async put(id: string, input: unknown): Promise<Obj> {
    this.check(id);
    const v = validateCollection(input);
    if (!v.ok) throw new HttpError(400, v.error);
    v.collection.info._postman_id = id;
    await this.save(id, v.collection);
    return v.collection;
  }
  async duplicate(id: string): Promise<Obj> {
    const src = await this.get(id);
    const copy = structuredClone(src);
    copy.info._postman_id = newId();
    copy.info.name = `${src.info.name} copy`;
    const reId = (items: Obj[]) =>
      items.forEach((it) => {
        it.id = newId();
        if (Array.isArray(it.item)) reId(it.item);
      });
    reId(copy.item);
    await this.save(copy.info._postman_id, copy);
    return copy;
  }
  async import(input: unknown): Promise<Obj> {
    let data = input;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (e) {
        throw new HttpError(400, `Not valid JSON: ${(e as Error).message}`);
      }
    }
    const v = validateCollection(data);
    if (!v.ok) throw new HttpError(400, v.error);
    const doc = v.collection;
    let id = doc.info._postman_id;
    if (!isValidId(id) || (await this.repo.exists(this.userId, id))) id = newId();
    doc.info._postman_id = id;
    await this.save(id, doc);
    return doc;
  }
}

export class UserEnvironments implements EnvironmentPort {
  constructor(private storage: StorageProvider, private userId: string) {}
  private get repo() {
    return this.storage.environments;
  }
  private check(id: string) {
    if (id === GLOBALS_ID || !isValidId(id)) throw new HttpError(400, 'Invalid environment id.');
  }
  async list() {
    const { items, warnings } = await this.repo.list(this.userId);
    const environments: Obj[] = [];
    for (const it of items) {
      const env: Obj = { ...it.doc, id: it.id, _postman_variable_scope: 'environment' };
      if (typeof env.name !== 'string' || !env.name.trim()) {
        warnings.push(`Skipped environment ${it.id}: missing name`);
        continue;
      }
      environments.push(env);
    }
    environments.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { environments, warnings };
  }
  async exists(id: string) {
    this.check(id);
    return this.repo.exists(this.userId, id);
  }
  async get(id: string): Promise<Obj> {
    this.check(id);
    const doc = await this.repo.get(this.userId, id);
    if (!doc) throw new HttpError(404, 'Environment not found.');
    const v = validateEnvironment(doc, { requireName: false });
    if (!v.ok) throw new HttpError(422, `Environment file is invalid: ${v.error}`);
    return { ...v.env, id, _postman_variable_scope: 'environment' };
  }
  async tryGet(id: unknown): Promise<Obj | null> {
    if (typeof id !== 'string' || !id) return null;
    try {
      return await this.get(id);
    } catch {
      return null;
    }
  }
  private async write(id: string, env: Obj): Promise<Obj> {
    const doc: Obj = { ...env, id, _postman_variable_scope: 'environment' };
    await this.repo.put(this.userId, id, String(doc.name ?? ''), doc);
    return doc;
  }
  async create(name: string, values: unknown[] = []): Promise<Obj> {
    const v = validateEnvironment({ name, values });
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(randomUUID(), v.env);
  }
  async update(id: string, input: unknown): Promise<Obj> {
    if (!(await this.exists(id))) throw new HttpError(404, 'Environment not found.');
    const v = validateEnvironment(input);
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(id, v.env);
  }
  async remove(id: string): Promise<void> {
    this.check(id);
    if (!(await this.repo.delete(this.userId, id))) throw new HttpError(404, 'Environment not found.');
  }
  async put(id: string, input: unknown): Promise<Obj> {
    this.check(id);
    const v = validateEnvironment(input);
    if (!v.ok) throw new HttpError(400, v.error);
    return this.write(id, v.env);
  }
  async duplicate(id: string): Promise<Obj> {
    const src = await this.get(id);
    return this.write(randomUUID(), { ...structuredClone(src), name: `${src.name} copy` });
  }
  async import(input: unknown): Promise<Obj> {
    let data = input;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (e) {
        throw new HttpError(400, `Not valid JSON: ${(e as Error).message}`);
      }
    }
    const v = validateEnvironment(data, { requireName: false });
    if (!v.ok) throw new HttpError(400, v.error);
    const env = v.env;
    if (typeof env.name !== 'string' || !env.name.trim()) {
      if (env._postman_variable_scope === 'globals') env.name = 'Imported globals';
      else throw new HttpError(400, 'Environment "name" is missing or empty.');
    }
    let id = env.id;
    if (!isValidId(id) || id === GLOBALS_ID || (await this.repo.exists(this.userId, id))) id = randomUUID();
    return this.write(id, env);
  }
  async getGlobals(): Promise<Obj> {
    const empty = { id: GLOBALS_ID, name: 'Globals', values: [], _postman_variable_scope: 'globals' };
    try {
      const g = await this.repo.getGlobals(this.userId);
      if (!g) return empty;
      const v = validateEnvironment(g, { requireName: false });
      if (!v.ok) throw new Error(v.error);
      return { ...v.env, id: GLOBALS_ID, name: v.env.name || 'Globals', _postman_variable_scope: 'globals' };
    } catch (e) {
      console.warn(`[molebila] Ignoring globals: ${(e as Error).message}`);
      return { ...empty, warning: `globals were ignored: ${(e as Error).message}` };
    }
  }
  async setGlobals(input: unknown): Promise<Obj> {
    const v = validateEnvironment(input, { requireName: false });
    if (!v.ok) throw new HttpError(400, v.error);
    const doc: Obj = { ...v.env, id: GLOBALS_ID, name: v.env.name || 'Globals', _postman_variable_scope: 'globals' };
    delete doc.warning;
    await this.repo.putGlobals(this.userId, doc);
    return doc;
  }
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class UserSettings implements SettingsPort {
  warning: string | undefined;
  constructor(private storage: StorageProvider, private userId: string) {}
  async get(): Promise<AppSettings> {
    let stored: Obj | null = null;
    try {
      stored = await this.storage.preferences.get(this.userId);
    } catch (e) {
      this.warning = `Preferences were ignored (${(e as Error).message}); defaults are used.`;
      return defaults();
    }
    const n = normalizeSettings(stored ?? {});
    if (!n.ok) {
      this.warning = `Preferences were ignored (${n.error}); defaults are used.`;
      return defaults();
    }
    this.warning = undefined;
    return n.settings;
  }
  async update(patch: unknown): Promise<AppSettings> {
    if (!isObj(patch)) throw new HttpError(400, 'Settings must be a JSON object.');
    const n = normalizeSettings(mergeSettings(await this.get(), patch));
    if (!n.ok) throw new HttpError(400, n.error);
    await this.replace(n.settings);
    return structuredClone(n.settings);
  }
  async replace(s: AppSettings): Promise<void> {
    await this.storage.preferences.put(this.userId, s as unknown as Obj);
    this.warning = undefined;
  }
  async logging() {
    return (await this.get()).logging;
  }
}

export class UserWorkspace implements WorkspacePort {
  constructor(private storage: StorageProvider, private userId: string) {}
  async read() {
    let raw: Obj | null;
    try {
      raw = await this.storage.workspace.get(this.userId);
    } catch (e) {
      return { snapshot: null, notice: `The saved workspace could not be restored (${(e as Error).message}). Started a fresh workspace.` };
    }
    if (!raw) return { snapshot: null };
    const v = validateSnapshot(raw);
    if (!v.ok) return { snapshot: null, notice: `The saved workspace could not be restored (${v.error}). Started a fresh workspace.` };
    return { snapshot: v.snapshot };
  }
  private async diskRevision(): Promise<number> {
    try {
      const v = validateSnapshot(await this.storage.workspace.get(this.userId));
      return v.ok ? v.snapshot.revision : 0;
    } catch {
      return 0;
    }
  }
  async write(snapshot: unknown, baseRevision: unknown) {
    const v = validateSnapshot(snapshot);
    if (!v.ok) throw new HttpError(400, `Invalid workspace: ${v.error}`);
    const prev = await this.diskRevision();
    const revision = prev + 1;
    const doc: WorkspaceSnapshot = { ...v.snapshot, revision };
    if (Buffer.byteLength(JSON.stringify(doc)) > MAX_WORKSPACE_BYTES) throw new HttpError(413, 'Workspace is larger than 5 MB and was not saved.');
    await this.storage.workspace.put(this.userId, doc as unknown as Obj);
    const conflict = typeof baseRevision === 'number' && baseRevision !== prev;
    return { revision, savedAt: doc.savedAt, conflict, previousRevision: prev };
  }
  async clear(): Promise<void> {
    await this.storage.workspace.clear(this.userId);
  }
}

export interface UserScope {
  userId: string;
  router: Router;
}

/** Everything one user can reach through `/api`, bound to that user's repositories. */
export function createUserScope(storage: StorageProvider, userId: string): UserScope {
  const collections = new UserCollections(storage, userId);
  const environments = new UserEnvironments(storage, userId);
  const settings = new UserSettings(storage, userId);
  const workspace = new UserWorkspace(storage, userId);
  const logs = new LogStore(storage.textStore(userId, 'logs'), () => settings.logging());
  const logger = makeLogger(logs, () => settings.logging());
  const backupsDir = storage.textStore(userId, 'backups');
  const secretStore = new SecretStore(storage.textStore(userId, 'secrets'));
  const codeReviewStore = new CodeReviewStore(storage.textStore(userId, 'code-review'));
  const liteDbaStore = new LiteDbaJsonStore(storage.textStore(userId, 'litedba'));
  const taskStore = new TaskStore(storage.textStore(userId, 'task'));
  const inspectorStore = new InspectorStore(storage.textStore(userId, 'inspector'));

  const loadScopes: ScopeLoader = async (body) => {
    const [env, globals, col] = await Promise.all([
      environments.tryGet(body.environmentId),
      environments.getGlobals(),
      typeof body.collectionId === 'string' && body.collectionId ? collections.get(body.collectionId).catch(() => null) : Promise.resolve(null),
    ]);
    return { environment: env?.values ?? null, globals: globals.values ?? null, collection: col?.variable ?? null, environmentName: env?.name };
  };

  const router = Router();
  router.use('/proxy', proxyRouter(loadScopes, logger));
  router.use('/cors-check', corsRouter(loadScopes, logger));
  router.use('/settings', settingsRouter(settings));
  router.use('/logs', logsRouter(logs));
  router.use('/data', dataRouter({ collections, environments, settings, workspace, logs, backupsDir }));
  router.use('/collections', collectionsRouter(collections));
  router.use('/environments', environmentsRouter(environments));
  router.use('/globals', globalsRouter(environments));
  router.use('/workspace', workspaceRouter(workspace));
  router.use('/secrets', secretsRouter(secretStore));
  router.use('/code-review', codeReviewRouter(codeReviewStore));
  router.use('/litedba', liteDbaRouter(liteDbaStore));
  router.use('/task', taskRouter(taskStore, taskDeps(taskStore)));
  router.use('/inspector', inspectorRouter(inspectorStore));
  return { userId, router };
}

/** Small LRU of scopes so routers are not rebuilt on every request. */
export class ScopeCache {
  private map = new Map<string, UserScope>();
  constructor(private storage: StorageProvider, private max = 200) {}
  get(userId: string): UserScope {
    let s = this.map.get(userId);
    if (s) {
      this.map.delete(userId);
    } else {
      s = createUserScope(this.storage, userId);
      if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value!);
    }
    this.map.set(userId, s);
    return s;
  }
}
