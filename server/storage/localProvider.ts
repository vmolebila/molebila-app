import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '../fsutil.js';
import { atomicWriteFile, toJsonText } from './atomic.js';
import { assertDocId, assertUserId, docFileName, isUserId, newUserId, parseDocFileName, resolveInside, slugify } from './ids.js';
import { KeyedMutex } from './lock.js';
import { FileTextStore, type TextStore } from './textStore.js';
import { migrateDoc, SCHEMA_VERSION, type DocKind } from './migrations.js';
import type {
  AuthRepository,
  AuthState,
  BatchOp,
  DocListing,
  EnvironmentRepository,
  NewUser,
  Obj,
  PreferenceRepository,
  StorageProvider,
  UserProfile,
  UserRepository,
  WorkName,
  WorkspaceRepository,
} from './types.js';

export interface LocalProviderOptions {
  dataDir: string;
  /** Max size of one collection/environment file (bytes). */
  maxDocBytes?: number;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const defaultAuthState = (): AuthState => ({ schemaVersion: SCHEMA_VERSION, otp: null, sessionsValidAfter: 0, lastLoginAt: null });

/** Low-level file helpers. Every path is built by `LocalFileStorageProvider` and checked to stay inside the root. */
async function readJson(file: string, label: string): Promise<unknown | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(422, `${label} file is corrupted (invalid JSON).`);
  }
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}

export class LocalFileStorageProvider implements StorageProvider {
  readonly name = 'local';
  readonly root: string;
  readonly maxDocBytes: number;
  private readonly mutex = new KeyedMutex();
  readonly users: UserRepository;
  readonly auth: AuthRepository;
  readonly preferences: PreferenceRepository;
  readonly workspace: WorkspaceRepository;
  readonly collections: DocFiles;
  readonly environments: EnvironmentRepository;

  constructor(opts: LocalProviderOptions) {
    this.root = path.resolve(opts.dataDir);
    this.maxDocBytes = opts.maxDocBytes ?? 5 * 1024 * 1024;
    this.users = new LocalUsers(this);
    this.auth = new LocalAuth(this);
    this.preferences = new LocalPreferences(this);
    this.workspace = new LocalWorkspace(this);
    this.collections = new DocFiles(this, 'collections', 'collection');
    this.environments = new LocalEnvironments(this);
  }

  // ---- paths (the only place that builds them) ----
  get systemDir() {
    return resolveInside(this.root, '_system');
  }
  get indexFile() {
    return resolveInside(this.root, '_system', 'users-index.json');
  }
  userDir(userId: string): string {
    assertUserId(userId);
    return resolveInside(this.root, 'users', userId);
  }
  userFile(userId: string, name: string): string {
    return resolveInside(this.userDir(userId), name);
  }
  workDir(userId: string, name: WorkName): string {
    return this.userFile(userId, name);
  }
  systemStore(): TextStore {
    return new FileTextStore(this.systemDir);
  }
  textStore(userId: string, name: WorkName): TextStore {
    return new FileTextStore(this.workDir(userId, name));
  }

  /** Serialize writes for one user. Not re-entrant. */
  withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    assertUserId(userId);
    return this.mutex.run(`user:${userId}`, fn);
  }
  withSystemLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.mutex.run('system', fn);
  }

  async writeDoc(file: string, data: unknown): Promise<void> {
    await atomicWriteFile(file, toJsonText(data));
  }

  async readDoc(file: string, kind: DocKind): Promise<Obj | undefined> {
    const raw = await readJson(file, kind);
    return raw === undefined ? undefined : migrateDoc(kind, raw);
  }

  // ---- lifecycle ----
  async init(): Promise<void> {
    try {
      await mkdir(this.systemDir, { recursive: true, mode: 0o700 });
      await mkdir(resolveInside(this.root, 'users'), { recursive: true, mode: 0o700 });
      const probe = resolveInside(this.root, `.write-test-${randomBytes(4).toString('hex')}`);
      await writeFile(probe, 'ok');
      await rm(probe, { force: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? 'ERROR';
      throw new Error(
        `DATA_DIR "${this.root}" is missing or not writable (${code}). Create it, make it writable for the app user, or set DATA_DIR to another folder. In Docker, mount a volume at DATA_DIR and make sure the container user may write to it.`,
      );
    }
    const versionFile = resolveInside(this.systemDir, 'schema-version.json');
    const v = (await readJson(versionFile, 'schema-version')) as Obj | undefined;
    if (v === undefined) {
      await this.writeDoc(versionFile, { schemaVersion: SCHEMA_VERSION, app: 'molebila', createdAt: new Date().toISOString() });
    } else if (!Number.isInteger(v.schemaVersion) || v.schemaVersion > SCHEMA_VERSION) {
      throw new Error(`DATA_DIR uses storage schemaVersion ${String(v.schemaVersion)}, but this app supports up to ${SCHEMA_VERSION}. Upgrade the app.`);
    } else if (v.schemaVersion < SCHEMA_VERSION) {
      // Documents are migrated lazily on read (see migrations.ts); only the marker moves forward here.
      await this.writeDoc(versionFile, { ...v, schemaVersion: SCHEMA_VERSION, migratedAt: new Date().toISOString() });
    }
    // Self-heal the index when it is missing or disagrees with the folders on disk.
    const users = this.users as LocalUsers;
    const [ids, index] = await Promise.all([users.listIds(), users.readIndex()]);
    const indexed = new Set(Object.values(index?.emails ?? {}));
    if (!index || ids.length !== indexed.size || ids.some((id) => !indexed.has(id))) await users.rebuildIndex();
  }

  // ---- all-or-nothing writes ----
  async applyBatch(userId: string, ops: BatchOp[]): Promise<void> {
    const dirs = { collection: 'collections', environment: 'environments' } as const;
    await this.withUserLock(userId, async () => {
      const staging = this.userFile(userId, `.staging-${randomBytes(6).toString('hex')}`);
      const undo = path.join(staging, 'undo');
      const puts = new Map<string, string>(); // target -> staged file
      const removals = new Set<string>();
      try {
        await mkdir(undo, { recursive: true, mode: 0o700 });
        let n = 0;
        for (const op of ops) {
          if (op.kind === 'preferences' || op.kind === 'globals') {
            const target = this.userFile(userId, op.kind === 'preferences' ? 'preferences.json' : 'globals.json');
            const body = op.kind === 'preferences' ? { schemaVersion: SCHEMA_VERSION, settings: op.doc } : { schemaVersion: SCHEMA_VERSION, environment: op.doc };
            const staged = path.join(staging, `${n++}.json`);
            await writeFile(staged, toJsonText(body), { mode: 0o600 });
            puts.set(target, staged);
            continue;
          }
          const files = (this.collections as DocFiles).forKind(op.kind);
          const dir = this.userFile(userId, dirs[op.kind]);
          const existing = await files.findFile(userId, op.id);
          if (op.op === 'delete') {
            if (existing) removals.add(path.join(dir, existing));
            continue;
          }
          const name = docFileName(slugify(op.name), op.id);
          const text = files.serialize(op.id, op.doc);
          const staged = path.join(staging, `${n++}.json`);
          await writeFile(staged, text, { mode: 0o600 });
          puts.set(path.join(dir, name), staged);
          if (existing && existing !== name) removals.add(path.join(dir, existing));
        }
        // Commit with rollback.
        const backups: { target: string; saved: string }[] = [];
        const created: string[] = [];
        let k = 0;
        try {
          for (const target of [...removals, ...puts.keys()]) {
            if (await exists(target)) {
              const saved = path.join(undo, `${k++}`);
              await rename(target, saved);
              backups.push({ target, saved });
            }
          }
          for (const [target, staged] of puts) {
            await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
            await rename(staged, target);
            created.push(target);
          }
        } catch (e) {
          for (const t of created) await rm(t, { force: true });
          for (const b of backups.reverse()) await rename(b.saved, b.target).catch(() => {});
          throw e;
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    });
  }
}

const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

// ---------------- users ----------------
interface UsersIndex {
  schemaVersion: number;
  updatedAt: string;
  emails: Record<string, string>;
}

class LocalUsers implements UserRepository {
  constructor(private p: LocalFileStorageProvider) {}

  async readIndex(): Promise<UsersIndex | null> {
    try {
      const d = await this.p.readDoc(this.p.indexFile, 'users-index');
      return d && typeof d.emails === 'object' && d.emails ? (d as UsersIndex) : null;
    } catch {
      return null; // unreadable index is rebuilt from disk
    }
  }
  private async writeIndex(emails: Record<string, string>) {
    const sorted = Object.fromEntries(Object.entries(emails).sort(([a], [b]) => a.localeCompare(b)));
    await this.p.writeDoc(this.p.indexFile, { schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), emails: sorted });
  }

  async listIds(): Promise<string[]> {
    const names = await listDir(resolveInside(this.p.root, 'users'));
    return names.filter(isUserId);
  }

  async get(userId: string): Promise<UserProfile | null> {
    const d = await this.p.readDoc(this.p.userFile(userId, 'profile.json'), 'profile');
    return d ? (d as UserProfile) : null;
  }

  async findIdByEmail(email: string): Promise<string | null> {
    const id = (await this.readIndex())?.emails[normalizeEmail(email)];
    return id && isUserId(id) ? id : null;
  }

  create(input: NewUser): Promise<UserProfile | null> {
    return this.p.withSystemLock(async () => {
      const email = normalizeEmail(input.email);
      const index = (await this.readIndex()) ?? { emails: {} as Record<string, string> };
      if (index.emails[email]) return null;
      let id = newUserId();
      while ((await exists(this.p.userDir(id)))) id = newUserId();
      const now = new Date().toISOString();
      const profile: UserProfile = {
        schemaVersion: SCHEMA_VERSION,
        id,
        name: input.name.trim(),
        email,
        phoneNo: input.phoneNo.trim(),
        expertise: input.expertise.trim(),
        createdAt: now,
        updatedAt: now,
      };
      const dir = this.p.userDir(id);
      await mkdir(path.join(dir, 'collections'), { recursive: true, mode: 0o700 });
      await mkdir(path.join(dir, 'environments'), { recursive: true, mode: 0o700 });
      await this.p.writeDoc(this.p.userFile(id, 'auth.json'), defaultAuthState());
      await this.p.writeDoc(this.p.userFile(id, 'preferences.json'), { schemaVersion: SCHEMA_VERSION, settings: {} });
      // profile.json is written last: a user "exists" once it is present.
      await this.p.writeDoc(this.p.userFile(id, 'profile.json'), profile);
      await this.writeIndex({ ...index.emails, [email]: id });
      return profile;
    });
  }

  rebuildIndex(): Promise<number> {
    return this.p.withSystemLock(async () => {
      const found: { id: string; email: string; createdAt: string }[] = [];
      for (const id of await this.listIds()) {
        try {
          const prof = await this.get(id);
          if (prof && typeof prof.email === 'string') found.push({ id, email: normalizeEmail(prof.email), createdAt: prof.createdAt });
        } catch (e) {
          console.warn(`[molebila] index rebuild: skipped ${id}: ${(e as Error).message}`);
        }
      }
      found.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id));
      const emails: Record<string, string> = {};
      for (const f of found) {
        if (emails[f.email]) console.warn(`[molebila] index rebuild: ${f.id} shares an email with ${emails[f.email]}; keeping the older user.`);
        else emails[f.email] = f.id;
      }
      await this.writeIndex(emails);
      return Object.keys(emails).length;
    });
  }
}

// ---------------- auth / preferences / workspace ----------------
class LocalAuth implements AuthRepository {
  constructor(private p: LocalFileStorageProvider) {}
  async get(userId: string): Promise<AuthState> {
    const d = await this.p.readDoc(this.p.userFile(userId, 'auth.json'), 'auth');
    return d ? ({ ...defaultAuthState(), ...d } as AuthState) : defaultAuthState();
  }
  update<T>(userId: string, fn: (state: AuthState) => T | Promise<T>): Promise<T> {
    return this.p.withUserLock(userId, async () => {
      const state = await this.get(userId);
      const result = await fn(state);
      await this.p.writeDoc(this.p.userFile(userId, 'auth.json'), { ...state, schemaVersion: SCHEMA_VERSION });
      return result;
    });
  }
}

class LocalPreferences implements PreferenceRepository {
  constructor(private p: LocalFileStorageProvider) {}
  async get(userId: string): Promise<Obj | null> {
    const d = await this.p.readDoc(this.p.userFile(userId, 'preferences.json'), 'preferences');
    return d && typeof d.settings === 'object' && d.settings ? d.settings : null;
  }
  put(userId: string, settings: Obj): Promise<void> {
    return this.p.withUserLock(userId, () => this.p.writeDoc(this.p.userFile(userId, 'preferences.json'), { schemaVersion: SCHEMA_VERSION, settings }));
  }
}

class LocalWorkspace implements WorkspaceRepository {
  constructor(private p: LocalFileStorageProvider) {}
  async get(userId: string): Promise<Obj | null> {
    const d = await this.p.readDoc(this.p.userFile(userId, 'workspace.json'), 'workspace');
    return d && typeof d.snapshot === 'object' && d.snapshot ? d.snapshot : null;
  }
  put(userId: string, snapshot: Obj): Promise<void> {
    return this.p.withUserLock(userId, () => this.p.writeDoc(this.p.userFile(userId, 'workspace.json'), { schemaVersion: SCHEMA_VERSION, snapshot }));
  }
  clear(userId: string): Promise<void> {
    return this.p.withUserLock(userId, () => rm(this.p.userFile(userId, 'workspace.json'), { force: true }));
  }
}

// ---------------- collections / environments ----------------
type DocDirKind = 'collection' | 'environment';

export class DocFiles {
  constructor(
    protected p: LocalFileStorageProvider,
    protected sub: 'collections' | 'environments',
    protected kind: DocDirKind,
  ) {}
  /** Used by `applyBatch` to reach the sibling repository of the other kind. */
  forKind(kind: DocDirKind): DocFiles {
    if (kind === this.kind) return this;
    return (kind === 'environment' ? this.p.environments : this.p.collections) as unknown as DocFiles;
  }

  protected dir(userId: string) {
    return this.p.userFile(userId, this.sub);
  }

  serialize(id: string, doc: Obj): string {
    const text = toJsonText({ schemaVersion: SCHEMA_VERSION, id, [this.kind]: doc });
    if (Buffer.byteLength(text) > this.p.maxDocBytes) throw new HttpError(413, `The ${this.kind} is larger than the ${fmtBytes(this.p.maxDocBytes)} limit.`);
    return text;
  }

  async findFile(userId: string, id: string): Promise<string | null> {
    assertDocId(id, `${this.kind} id`);
    for (const n of await listDir(this.dir(userId))) if (parseDocFileName(n)?.id === id) return n;
    return null;
  }

  private async readFileDoc(userId: string, name: string): Promise<{ id: string; doc: Obj }> {
    const env = await this.p.readDoc(path.join(this.dir(userId), name), this.kind);
    const parsed = parseDocFileName(name);
    if (!env || !parsed) throw new HttpError(422, `${this.kind} file is missing.`);
    if (env.id !== parsed.id) throw new HttpError(422, `${this.kind} file id does not match its file name.`);
    const doc = env[this.kind];
    if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new HttpError(422, `${this.kind} file has no "${this.kind}" object.`);
    return { id: parsed.id, doc };
  }

  async list(userId: string): Promise<DocListing> {
    const items: DocListing['items'] = [];
    const warnings: string[] = [];
    for (const n of await listDir(this.dir(userId))) {
      if (n.startsWith('.') || !n.endsWith('.json')) continue;
      if (!parseDocFileName(n)) {
        warnings.push(`Skipped "${n}": file name is not <slug>--<id>.json.`);
        continue;
      }
      try {
        items.push(await this.readFileDoc(userId, n));
      } catch (e) {
        const msg = `Skipped "${n}": ${(e as Error).message}`;
        console.warn(`[molebila] ${msg}`);
        warnings.push(msg);
      }
    }
    return { items, warnings };
  }

  async get(userId: string, id: string): Promise<Obj | null> {
    const name = await this.findFile(userId, id);
    return name ? (await this.readFileDoc(userId, name)).doc : null;
  }

  async exists(userId: string, id: string): Promise<boolean> {
    return (await this.findFile(userId, id)) !== null;
  }

  async put(userId: string, id: string, name: string, doc: Obj): Promise<void> {
    assertDocId(id, `${this.kind} id`);
    const text = this.serialize(id, doc);
    await this.p.withUserLock(userId, async () => {
      const existing = await this.findFile(userId, id);
      const fileName = docFileName(slugify(name), id);
      await atomicWriteFile(path.join(this.dir(userId), fileName), text);
      if (existing && existing !== fileName) await rm(path.join(this.dir(userId), existing), { force: true });
    });
  }

  delete(userId: string, id: string): Promise<boolean> {
    return this.p.withUserLock(userId, async () => {
      const existing = await this.findFile(userId, id);
      if (!existing) return false;
      await rm(path.join(this.dir(userId), existing), { force: true });
      return true;
    });
  }
}

class LocalEnvironments extends DocFiles implements EnvironmentRepository {
  constructor(p: LocalFileStorageProvider) {
    super(p, 'environments', 'environment');
  }
  async getGlobals(userId: string): Promise<Obj | null> {
    const d = await this.p.readDoc(this.p.userFile(userId, 'globals.json'), 'globals');
    return d && typeof d.environment === 'object' && d.environment ? d.environment : null;
  }
  putGlobals(userId: string, doc: Obj): Promise<void> {
    return this.p.withUserLock(userId, () => this.p.writeDoc(this.p.userFile(userId, 'globals.json'), { schemaVersion: SCHEMA_VERSION, environment: doc }));
  }
}
