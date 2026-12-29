import { randomUUID } from 'node:crypto';
import {
  DEFAULT_PROJECT_ID,
  ENV_TYPE_DEFAULTS,
  type ConnectionEnvType,
  type ConnectionFolder,
  type DbConnection,
  type DbConnectionInput,
  type DbeaverProjectSource,
  type LiteDbaProject,
  type QueryHistoryEntry,
  type SavedScript,
  type SshConfig,
} from '../../../shared/litedba.js';
import { HttpError } from '../../fsutil.js';
import { toJsonText } from '../../storage/atomic.js';
import { FileTextStore, asTextStore, type TextStore } from '../../storage/textStore.js';
import { KeyedMutex } from '../../storage/lock.js';
import { migrateSqliteIfNeeded } from './migrateSqlite.js';
import { CredentialVault, redactSecrets, type ConnectionSecrets } from './vault.js';

export const SCHEMA_VERSION = 1;
export const HISTORY_CAP = 500;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Connection as stored on disk: no derived `has*` flags, secrets as one encrypted blob. */
export type StoredSsh = Omit<SshConfig, 'hasPassword' | 'hasPrivateKey' | 'hasPassphrase'>;
export type StoredConnection = Omit<DbConnection, 'hasPassword' | 'ssh'> & { ssh?: StoredSsh; secretsEnc: string | null };
export interface ProjectFile {
  schemaVersion: number;
  project: LiteDbaProject;
  folders: ConnectionFolder[];
  connections: StoredConnection[];
  scripts: SavedScript[];
}
export interface HistoryFile {
  schemaVersion: number;
  entries: QueryHistoryEntry[];
}
/** Writes one named document (`projects/<id>/project.json`, ...). */
type WriteFn = (name: string, text: string) => Promise<void>;
export interface JsonStoreOptions {
  /** Test-only: replace the atomic writer (fault injection). */
  writeFile?: WriteFn;
}

const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const sshMeta = (ssh: DbConnectionInput['ssh']): StoredSsh | undefined =>
  ssh ? { enabled: Boolean(ssh.enabled), host: ssh.host, port: ssh.port, username: ssh.username, authMethod: ssh.authMethod } : undefined;
export const emptyProjectFile = (project: LiteDbaProject): ProjectFile => ({ schemaVersion: SCHEMA_VERSION, project, folders: [], connections: [], scripts: [] });
export const newProject = (id: string, name: string, now = Date.now(), source?: DbeaverProjectSource): LiteDbaProject => ({
  id,
  name,
  ...(source ? { source } : {}),
  settings: { defaultRowLimit: 500, autoRefreshSec: 5 },
  createdAt: now,
  updatedAt: now,
});

/**
 * Lite DBA persistence as named JSON documents (files in a folder, or rows in the database):
 *   projects/<id>/project.json   project, folders, connections (secrets encrypted), scripts
 *   projects/<id>/history.json   query history (newest first, capped)
 *   backups/<id>-<ISO>.json      snapshots before import / delete
 * Reads come from an in-memory cache. Each write clones the cached file, writes it atomically and only then
 * replaces the cache, so a failed write leaves memory and disk unchanged (all-or-nothing per project).
 */
export class LiteDbaJsonStore {
  readonly vault: CredentialVault;
  /** Startup problem shown in the UI (failed migration, unreadable project file). */
  warning: string | undefined;
  private readonly store: TextStore;
  private readonly files = new Map<string, ProjectFile>();
  private readonly history = new Map<string, HistoryFile>();
  /** Projects loaded from a file with a newer schemaVersion: never written. */
  private readonly readOnly = new Set<string>();
  /** Projects that exist only in memory until their first write. */
  private readonly unsaved = new Set<string>();
  private readonly owner = new Map<string, string>(); // connection/folder/script id -> project id
  private readonly mutex = new KeyedMutex();
  private readonly write: WriteFn;

  constructor(dir: string | TextStore, opts: JsonStoreOptions = {}) {
    this.store = asTextStore(dir);
    this.vault = new CredentialVault(this.store);
    this.write = opts.writeFile ?? ((n, t) => this.store.put(n, t));
    this.init();
  }

  // ---------- startup ----------
  private init() {
    // The very old litedba.sqlite file only exists in the folder layout.
    const migration = this.store instanceof FileTextStore ? migrateSqliteIfNeeded(this.store.root, `${this.store.root}/projects`) : { status: 'none' as const };
    if (migration.status === 'failed') {
      this.warning = `LiteDBA migration from litedba.sqlite failed (${migration.error}). The SQLite file was left untouched; Lite DBA started empty.`;
      console.error(`LiteDBA migration failed: ${migration.error}`);
    }
    const ids = new Set<string>();
    for (const e of this.store.listSync('projects/')) {
      const parts = e.name.split('/');
      if (parts.length === 3 && ID_RE.test(parts[1])) ids.add(parts[1]);
    }
    for (const id of [...ids].sort()) this.loadProject(id);
    if (!this.files.has(DEFAULT_PROJECT_ID)) {
      const file = emptyProjectFile(newProject(DEFAULT_PROJECT_ID, 'Default Workspace'));
      this.files.set(DEFAULT_PROJECT_ID, file);
      this.history.set(DEFAULT_PROJECT_ID, { schemaVersion: SCHEMA_VERSION, entries: [] });
      // After a failed migration nothing is written until the user changes something,
      // so the next start can retry the migration.
      this.unsaved.add(DEFAULT_PROJECT_ID);
    }
  }
  private loadProject(id: string) {
    let file: ProjectFile;
    try {
      const text = this.store.getSync(`projects/${id}/project.json`);
      if (text === undefined) throw new Error('missing');
      file = JSON.parse(text) as ProjectFile;
      if (!file?.project || file.project.id !== id || !Array.isArray(file.connections)) throw new Error('unexpected content');
    } catch (e) {
      const msg = `Project file "${id}" could not be read (${(e as Error).message}); it was not loaded and was not changed.`;
      this.warning = this.warning ? `${this.warning} ${msg}` : msg;
      return;
    }
    file.folders ??= [];
    file.scripts ??= [];
    if (!(typeof file.schemaVersion === 'number' && file.schemaVersion <= SCHEMA_VERSION)) this.readOnly.add(id);
    this.files.set(id, file);
    let hist: HistoryFile = { schemaVersion: SCHEMA_VERSION, entries: [] };
    try {
      const h = JSON.parse(this.store.getSync(`projects/${id}/history.json`) ?? 'null') as HistoryFile;
      if (Array.isArray(h?.entries)) hist = h;
    } catch {
      /* no history yet */
    }
    this.history.set(id, hist);
    this.reindex(id);
  }
  private reindex(projectId: string) {
    for (const [k, v] of this.owner) if (v === projectId) this.owner.delete(k);
    const f = this.files.get(projectId);
    if (!f) return;
    for (const x of [...f.folders, ...f.connections, ...f.scripts]) this.owner.set(x.id, projectId);
  }

  // ---------- low-level ----------
  private projectFilePath(id: string) {
    if (!ID_RE.test(id)) throw new HttpError(400, 'Invalid project id.');
    return `projects/${id}/project.json`;
  }
  private requireFile(id: string): ProjectFile {
    const f = this.files.get(id);
    if (!f) throw new HttpError(404, 'Project not found.');
    return f;
  }
  hasProject(id: string): boolean {
    return this.files.has(id);
  }
  /** Read-only view of a project file (deep copy). */
  projectView(id: string): ProjectFile {
    return structuredClone(this.requireFile(id));
  }
  /**
   * Clone, mutate, write atomically, then swap the cache. `create` makes a new project file.
   * Throws (and changes nothing) when the write fails.
   */
  async applyProjectChanges<T>(id: string, mutate: (f: ProjectFile) => T, create?: LiteDbaProject): Promise<T> {
    const file = this.projectFilePath(id);
    return this.mutex.run(file, async () => {
      let cur = this.files.get(id);
      if (!cur) {
        if (!create) throw new HttpError(404, 'Project not found.');
        cur = emptyProjectFile(create);
      }
      if (this.readOnly.has(id)) throw new HttpError(409, `Project file "${id}" uses a newer schemaVersion; this app cannot change it.`);
      const next = structuredClone(cur);
      const result = mutate(next);
      await this.write(file, toJsonText(next));
      this.files.set(id, next);
      if (!this.history.has(id)) this.history.set(id, { schemaVersion: SCHEMA_VERSION, entries: [] });
      this.unsaved.delete(id);
      this.reindex(id);
      return result;
    });
  }
  private ownerOf(id: string): string | undefined {
    return this.owner.get(id);
  }

  // ---------- projects ----------
  listProjects(): LiteDbaProject[] {
    return [...this.files.values()].map((f) => structuredClone(f.project)).sort((a, b) => a.createdAt - b.createdAt || byName(a, b));
  }
  getProject(id: string): LiteDbaProject | null {
    const f = this.files.get(id);
    return f ? structuredClone(f.project) : null;
  }
  async createProject(name: string, source?: DbeaverProjectSource): Promise<LiteDbaProject> {
    const clean = name.trim();
    if (!clean) throw new HttpError(400, 'Project name is required.');
    const p = newProject(randomUUID(), clean, Date.now(), source);
    await this.applyProjectChanges(p.id, () => undefined, p);
    return this.getProject(p.id)!;
  }
  async renameProject(id: string, name: string): Promise<LiteDbaProject> {
    const clean = name.trim();
    if (!clean) throw new HttpError(400, 'Project name is required.');
    await this.applyProjectChanges(id, (f) => {
      f.project.name = clean;
      f.project.updatedAt = Date.now();
    });
    return this.getProject(id)!;
  }
  /** Snapshot (project + history) into backups/. Returns the backup file path. */
  async snapshotProject(id: string, reason = 'snapshot'): Promise<string> {
    const f = this.requireFile(id);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = `backups/${id}-${stamp}-${reason.replace(/[^a-z0-9-]/gi, '')}.json`;
    await this.write(file, toJsonText({ project: f, history: this.history.get(id) ?? null }));
    return file;
  }
  async deleteProject(id: string): Promise<void> {
    if (id === DEFAULT_PROJECT_ID) throw new HttpError(400, 'The default project cannot be deleted.');
    const file = this.projectFilePath(id);
    this.requireFile(id);
    await this.snapshotProject(id, 'delete');
    await this.mutex.run(file, async () => {
      for (const e of await this.store.list(`projects/${id}/`)) await this.store.remove(e.name);
      this.files.delete(id);
      this.history.delete(id);
      this.reindex(id);
    });
  }

  // ---------- folders ----------
  listFolders(projectId = DEFAULT_PROJECT_ID): ConnectionFolder[] {
    return structuredClone(this.requireFile(projectId).folders).sort((a, b) => a.sortOrder - b.sortOrder || byName(a, b));
  }
  async createFolder(name: string, parentId: string | null = null, projectId = DEFAULT_PROJECT_ID): Promise<ConnectionFolder> {
    const folder: ConnectionFolder = { id: randomUUID(), projectId, parentId, name: name.trim(), sortOrder: 0 };
    await this.applyProjectChanges(projectId, (f) => {
      if (parentId && !f.folders.some((x) => x.id === parentId)) throw new HttpError(400, 'Parent folder not found in this project.');
      f.folders.push(folder);
    });
    return folder;
  }
  /** Same semantics as the old SQLite schema: sub-folders cascade, their connections move to the root. */
  async deleteFolder(id: string): Promise<void> {
    const projectId = this.ownerOf(id);
    if (!projectId) return;
    await this.applyProjectChanges(projectId, (f) => {
      const gone = new Set([id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const x of f.folders) if (x.parentId && gone.has(x.parentId) && !gone.has(x.id)) (gone.add(x.id), (grew = true));
      }
      f.folders = f.folders.filter((x) => !gone.has(x.id));
      for (const c of f.connections) if (c.folderId && gone.has(c.folderId)) c.folderId = null;
    });
  }

  // ---------- connections ----------
  toPublic(c: StoredConnection): DbConnection {
    const secrets = this.vault.decrypt(c.secretsEnc);
    const { secretsEnc: _s, ...rest } = structuredClone(c);
    return {
      ...rest,
      hasPassword: Boolean(secrets.password),
      ssh: rest.ssh
        ? { ...rest.ssh, hasPassword: Boolean(secrets.sshPassword), hasPrivateKey: Boolean(secrets.sshPrivateKey), hasPassphrase: Boolean(secrets.sshPassphrase) }
        : undefined,
    };
  }
  private findStored(id: string): { projectId: string; conn: StoredConnection } | null {
    const projectId = this.ownerOf(id);
    const conn = projectId ? this.files.get(projectId)?.connections.find((c) => c.id === id) : undefined;
    return projectId && conn ? { projectId, conn } : null;
  }
  listConnections(projectId = DEFAULT_PROJECT_ID): DbConnection[] {
    return this.requireFile(projectId).connections.map((c) => this.toPublic(c)).sort(byName);
  }
  getConnection(id: string): DbConnection | null {
    const f = this.findStored(id);
    return f ? this.toPublic(f.conn) : null;
  }
  getConnectionWithSecrets(id: string): { connection: DbConnection; secrets: ConnectionSecrets } | null {
    const f = this.findStored(id);
    return f ? { connection: this.toPublic(f.conn), secrets: this.vault.decrypt(f.conn.secretsEnc) } : null;
  }
  /** Build a stored connection from API input (also used by import). */
  buildConnection(input: DbConnectionInput, projectId: string, id: string = randomUUID(), now = Date.now()): StoredConnection {
    const envType: ConnectionEnvType = input.envType || 'dev';
    const envDefaults = ENV_TYPE_DEFAULTS[envType] ?? ENV_TYPE_DEFAULTS.dev;
    const secrets: ConnectionSecrets = {};
    if (input.password) secrets.password = input.password;
    if (input.ssh?.password) secrets.sshPassword = input.ssh.password;
    if (input.ssh?.privateKey) secrets.sshPrivateKey = input.ssh.privateKey;
    if (input.ssh?.passphrase) secrets.sshPassphrase = input.ssh.passphrase;
    const c: StoredConnection = {
      id,
      projectId,
      folderId: input.folderId ?? null,
      name: input.name.trim(),
      driver: input.driver,
      envType,
      color: input.color ?? envDefaults.color,
      confirmBeforeWrite: input.confirmBeforeWrite !== undefined ? Boolean(input.confirmBeforeWrite) : envDefaults.confirmBeforeWrite,
      readOnly: Boolean(input.readOnly),
      disabled: Boolean(input.disabled),
      secretsEnc: Object.keys(secrets).length > 0 ? this.vault.encrypt(secrets) : null,
      createdAt: now,
      updatedAt: now,
    };
    if (input.originalDriver !== undefined) c.originalDriver = input.originalDriver;
    if (input.host !== undefined && input.host !== null) c.host = input.host;
    if (input.port !== undefined && input.port !== null) c.port = input.port;
    if (input.database !== undefined && input.database !== null) c.database = input.database;
    if (input.username !== undefined && input.username !== null) c.username = input.username;
    if (input.ssl) c.ssl = input.ssl;
    const ssh = sshMeta(input.ssh);
    if (ssh) c.ssh = ssh;
    if (input.properties) c.properties = input.properties;
    if (input.raw) c.raw = input.raw;
    if (input.source) c.source = input.source;
    if (input.notes?.length) c.notes = input.notes;
    return c;
  }
  async createConnection(input: DbConnectionInput): Promise<DbConnection> {
    const projectId = input.projectId || DEFAULT_PROJECT_ID;
    const c = this.buildConnection(input, projectId);
    await this.applyProjectChanges(projectId, (f) => {
      if (c.folderId && !f.folders.some((x) => x.id === c.folderId)) throw new HttpError(400, 'Folder not found in this project.');
      f.connections.push(c);
    });
    return this.getConnection(c.id)!;
  }
  async updateConnection(id: string, input: Partial<DbConnectionInput>): Promise<DbConnection | null> {
    const found = this.findStored(id);
    if (!found) return null;
    await this.applyProjectChanges(found.projectId, (f) => {
      const c = f.connections.find((x) => x.id === id)!;
      const secrets = this.vault.decrypt(c.secretsEnc);
      if (input.clearPassword) delete secrets.password;
      else if (input.password !== undefined && input.password !== '') secrets.password = input.password;
      if (input.ssh?.clearSecrets) {
        delete secrets.sshPassword;
        delete secrets.sshPrivateKey;
        delete secrets.sshPassphrase;
      } else if (input.ssh) {
        if (input.ssh.password) secrets.sshPassword = input.ssh.password;
        if (input.ssh.privateKey) secrets.sshPrivateKey = input.ssh.privateKey;
        if (input.ssh.passphrase) secrets.sshPassphrase = input.ssh.passphrase;
      }
      if (input.folderId !== undefined) {
        if (input.folderId && !f.folders.some((x) => x.id === input.folderId)) throw new HttpError(400, 'Folder not found in this project.');
        c.folderId = input.folderId;
      }
      if (input.name !== undefined) c.name = input.name.trim();
      if (input.driver !== undefined) c.driver = input.driver;
      if (input.originalDriver !== undefined) c.originalDriver = input.originalDriver;
      const nextEnv = input.envType ?? c.envType;
      c.envType = nextEnv;
      if (input.color !== undefined) c.color = input.color;
      else c.color ??= ENV_TYPE_DEFAULTS[nextEnv].color;
      if (input.confirmBeforeWrite !== undefined) c.confirmBeforeWrite = Boolean(input.confirmBeforeWrite);
      if (input.readOnly !== undefined) c.readOnly = Boolean(input.readOnly);
      for (const k of ['host', 'port', 'database', 'username'] as const) {
        if (input[k] !== undefined) {
          if (input[k] === null) delete c[k];
          else (c as Record<string, unknown>)[k] = input[k];
        }
      }
      if (input.ssl !== undefined) {
        if (input.ssl) c.ssl = input.ssl;
        else delete c.ssl;
      }
      if (input.ssh !== undefined) {
        const s = sshMeta(input.ssh);
        if (s) c.ssh = s;
        else delete c.ssh;
      }
      if (input.properties !== undefined) c.properties = input.properties;
      if (input.disabled !== undefined) c.disabled = Boolean(input.disabled);
      if (input.raw !== undefined) c.raw = input.raw;
      if (input.notes !== undefined) c.notes = input.notes;
      c.secretsEnc = Object.keys(secrets).length > 0 ? this.vault.encrypt(secrets) : null;
      c.updatedAt = Date.now();
    });
    return this.getConnection(id);
  }
  async duplicateConnection(id: string): Promise<DbConnection | null> {
    const found = this.findStored(id);
    if (!found) return null;
    const now = Date.now();
    const copy: StoredConnection = { ...structuredClone(found.conn), id: randomUUID(), name: `${found.conn.name} (Copy)`, createdAt: now, updatedAt: now };
    delete copy.source; // the copy is not the DBeaver connection; re-import must not match it
    await this.applyProjectChanges(found.projectId, (f) => void f.connections.push(copy));
    return this.getConnection(copy.id);
  }
  async deleteConnection(id: string): Promise<void> {
    const found = this.findStored(id);
    if (!found) return;
    await this.applyProjectChanges(found.projectId, (f) => {
      f.connections = f.connections.filter((c) => c.id !== id);
      for (const s of f.scripts) if (s.connectionId === id) s.connectionId = null;
    });
  }

  // ---------- scripts ----------
  listScripts(projectId = DEFAULT_PROJECT_ID): SavedScript[] {
    return structuredClone(this.requireFile(projectId).scripts).sort((a, b) => b.updatedAt - a.updatedAt);
  }
  async saveScript(input: { id?: string; projectId?: string; folderPath?: string; name: string; connectionId?: string | null; sql: string }): Promise<SavedScript> {
    const now = Date.now();
    const existingProject = input.id ? this.ownerOf(input.id) : undefined;
    const projectId = existingProject ?? input.projectId ?? DEFAULT_PROJECT_ID;
    const id = input.id && (existingProject || ID_RE.test(input.id)) ? input.id : randomUUID();
    return this.applyProjectChanges(projectId, (f) => {
      const s = f.scripts.find((x) => x.id === id);
      if (s) {
        Object.assign(s, { folderPath: input.folderPath ?? '', name: input.name.trim(), connectionId: input.connectionId ?? null, sql: input.sql, updatedAt: now });
        return structuredClone(s);
      }
      const created: SavedScript = { id, projectId, folderPath: input.folderPath ?? '', name: input.name.trim(), connectionId: input.connectionId ?? null, sql: input.sql, createdAt: now, updatedAt: now };
      f.scripts.push(created);
      return structuredClone(created);
    });
  }
  async deleteScript(id: string): Promise<void> {
    const projectId = this.ownerOf(id);
    if (!projectId) return;
    await this.applyProjectChanges(projectId, (f) => {
      f.scripts = f.scripts.filter((s) => s.id !== id);
    });
  }

  // ---------- history ----------
  async addHistory(entry: Omit<QueryHistoryEntry, 'id' | 'executedAt'>): Promise<QueryHistoryEntry> {
    const projectId = entry.projectId || DEFAULT_PROJECT_ID;
    const full: QueryHistoryEntry = { id: randomUUID(), executedAt: Date.now(), ...entry, projectId };
    if (!this.files.has(projectId) || this.readOnly.has(projectId)) return full;
    if (!ID_RE.test(projectId)) throw new HttpError(400, 'Invalid project id.');
    const file = `projects/${projectId}/history.json`;
    await this.mutex.run(file, async () => {
      if (this.unsaved.has(projectId)) await this.applyProjectChanges(projectId, () => undefined);
      const cur = this.history.get(projectId) ?? { schemaVersion: SCHEMA_VERSION, entries: [] };
      const next: HistoryFile = { schemaVersion: SCHEMA_VERSION, entries: [full, ...cur.entries].slice(0, HISTORY_CAP) };
      try {
        await this.write(file, toJsonText(next));
        this.history.set(projectId, next);
      } catch (e) {
        // History is best effort: a failed write must not fail the query response.
        console.error(`LiteDBA history write failed: ${redactSecrets((e as Error).message)}`);
      }
    });
    return full;
  }
  listHistory(projectId = DEFAULT_PROJECT_ID, limit = 100): QueryHistoryEntry[] {
    this.requireFile(projectId);
    return structuredClone((this.history.get(projectId)?.entries ?? []).slice(0, limit));
  }
}
