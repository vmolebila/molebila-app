import { mkdir, writeFile, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { HttpError } from '../fsutil.js';
import { assertDocId, assertUserId, isUserId, newUserId, resolveInside } from './ids.js';
import { importLocalIntoSqlite, importWorkFiles } from './importLocal.js';
import { KeyedMutex } from './lock.js';
import { KV_SCHEMA, SqliteTextStore, type TextStore } from './textStore.js';
import { SCHEMA_VERSION } from './migrations.js';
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
export const DB_FILE = 'molebila.db';
export interface SqliteProviderOptions {
  dataDir: string;
  /** Max size of one collection/environment document (bytes). */
  maxDocBytes?: number;
}
type DocKind = 'collection' | 'environment';
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const defaultAuthState = (): AuthState => ({ schemaVersion: SCHEMA_VERSION, otp: null, sessionsValidAfter: 0, lastLoginAt: null });
const fmtBytes = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  email_norm TEXT NOT NULL UNIQUE,
  phone_no TEXT NOT NULL,
  expertise TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_docs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('auth','preferences','workspace','globals')),
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind)
);
CREATE TABLE IF NOT EXISTS docs (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('collection','environment')),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind, id)
);
`;
/**
 * All molebila data in one SQLite file (`<DATA_DIR>/molebila.db`), via the built-in `node:sqlite`.
 * Every method runs its statements synchronously, so each one is atomic; multi-statement writes use
 * an explicit transaction that never awaits in the middle.
 */
export class SqliteStorageProvider implements StorageProvider {
  readonly name = 'sqlite';
  readonly root: string;
  readonly maxDocBytes: number;
  readonly dbFile: string;
  db!: DatabaseSync;
  private readonly mutex = new KeyedMutex();
  readonly users: UserRepository;
  readonly auth: AuthRepository;
  readonly preferences: PreferenceRepository;
  readonly workspace: WorkspaceRepository;
  readonly collections: SqlDocs;
  readonly environments: SqlEnvironments;
  constructor(opts: SqliteProviderOptions) {
    this.root = path.resolve(opts.dataDir);
    this.maxDocBytes = opts.maxDocBytes ?? 5 * 1024 * 1024;
    this.dbFile = path.join(this.root, DB_FILE);
    this.users = new SqlUsers(this);
    this.auth = new SqlAuth(this);
    this.preferences = new SqlPreferences(this);
    this.workspace = new SqlWorkspace(this);
    this.collections = new SqlDocs(this, 'collection');
    this.environments = new SqlEnvironments(this);
  }
  systemStore(): TextStore {
    return new SqliteTextStore(() => this.db, '_system', 'system');
  }
  textStore(userId: string, name: WorkName): TextStore {
    assertUserId(userId);
    return new SqliteTextStore(() => this.db, userId, name);
  }
  withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    assertUserId(userId);
    return this.mutex.run(`user:${userId}`, fn);
  }
  /** Run `fn` inside one transaction. `fn` must be synchronous. */
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw e;
    }
  }
  async init(): Promise<void> {
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const probe = path.join(this.root, `.write-test-${randomBytes(4).toString('hex')}`);
      await writeFile(probe, 'ok');
      await rm(probe, { force: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? 'ERROR';
      throw new Error(
        `DATA_DIR "${this.root}" is missing or not writable (${code}). Create it, make it writable for the app user, or set DATA_DIR to another folder. In Docker, mount a volume at DATA_DIR and make sure the container user may write to it.`,
      );
    }
    if (this.db) return;
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.db.exec(SCHEMA);
    this.db.exec(KV_SCHEMA);
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as { value: string } | undefined;
    if (!row) {
      this.db.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', ?)").run(String(SCHEMA_VERSION));
    } else if (Number(row.value) > SCHEMA_VERSION) {
      throw new Error(`${DB_FILE} uses storage schemaVersion ${row.value}, but this app supports up to ${SCHEMA_VERSION}. Upgrade the app.`);
    }
    // Old JSON layout -> SQLite, once. Imported files are deleted after the copy is verified.
    const report = (await importLocalIntoSqlite(this)) ?? { users: 0, collections: 0, environments: 0, files: 0, warnings: [] as string[] };
    await importWorkFiles(this, report);
    if (report.users || report.files) {
      console.log(`[molebila] Imported ${report.users} user(s), ${report.collections} collection(s), ${report.environments} environment(s) and ${report.files} app file(s) from JSON files into ${DB_FILE}.`);
    }
    for (const w of report.warnings) console.warn(`[molebila] import: ${w}`);
  }
  close(): void {
    if (this.db?.isOpen) this.db.close();
  }
  async applyBatch(userId: string, ops: BatchOp[]): Promise<void> {
    await this.withUserLock(userId, async () => {
      const prepared = ops.map((op) => {
        if (op.kind === 'preferences' || op.kind === 'globals') return { op, text: JSON.stringify(op.kind === 'preferences' ? { schemaVersion: SCHEMA_VERSION, settings: op.doc } : { schemaVersion: SCHEMA_VERSION, environment: op.doc }) };
        const docs = op.kind === 'collection' ? this.collections : this.environments;
        return { op, text: op.op === 'put' ? docs.serialize(op.id, op.doc) : '' };
      });
      this.tx(() => {
        for (const { op, text } of prepared) {
          if (op.kind === 'preferences' || op.kind === 'globals') this.putUserDoc(userId, op.kind, text);
          else if (op.op === 'delete') {
            assertDocId(op.id, `${op.kind} id`);
            this.db.prepare('DELETE FROM docs WHERE user_id = ? AND kind = ? AND id = ?').run(userId, op.kind, op.id);
          } else (op.kind === 'collection' ? this.collections : this.environments).putSync(userId, op.id, op.name, text);
        }
      });
    });
  }
  // ---- helpers shared by the repositories ----
  getUserDoc(userId: string, kind: 'auth' | 'preferences' | 'workspace' | 'globals'): Obj | undefined {
    const row = this.db.prepare('SELECT json FROM user_docs WHERE user_id = ? AND kind = ?').get(userId, kind) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as Obj) : undefined;
  }
  putUserDoc(userId: string, kind: 'auth' | 'preferences' | 'workspace' | 'globals', text: string): void {
    this.db
      .prepare('INSERT INTO user_docs (user_id, kind, json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, kind) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
      .run(userId, kind, text, new Date().toISOString());
  }
  userExists(userId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId);
  }
}
// ---------------- users ----------------
interface UserRow {
  id: string;
  name: string;
  email: string;
  phone_no: string;
  expertise: string;
  schema_version: number;
  created_at: string;
  updated_at: string;
}
const toProfile = (r: UserRow): UserProfile => ({ schemaVersion: r.schema_version, id: r.id, name: r.name, email: r.email, phoneNo: r.phone_no, expertise: r.expertise, createdAt: r.created_at, updatedAt: r.updated_at });
export class SqlUsers implements UserRepository {
  constructor(private p: SqliteStorageProvider) {}
  async listIds(): Promise<string[]> {
    return (this.p.db.prepare('SELECT id FROM users ORDER BY created_at, id').all() as { id: string }[]).map((r) => r.id);
  }
  async get(userId: string): Promise<UserProfile | null> {
    if (!isUserId(userId)) return null;
    const r = this.p.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    return r ? toProfile(r) : null;
  }
  async findIdByEmail(email: string): Promise<string | null> {
    const r = this.p.db.prepare('SELECT id FROM users WHERE email_norm = ?').get(normalizeEmail(email)) as { id: string } | undefined;
    return r?.id ?? null;
  }
  async create(input: NewUser): Promise<UserProfile | null> {
    const email = normalizeEmail(input.email);
    const now = new Date().toISOString();
    return this.p.tx(() => {
      if (this.p.db.prepare('SELECT 1 FROM users WHERE email_norm = ?').get(email)) return null;
      let id = newUserId();
      while (this.p.userExists(id)) id = newUserId();
      const profile: UserProfile = { schemaVersion: SCHEMA_VERSION, id, name: input.name.trim(), email, phoneNo: input.phoneNo.trim(), expertise: input.expertise.trim(), createdAt: now, updatedAt: now };
      this.insert(profile);
      this.p.putUserDoc(id, 'auth', JSON.stringify(defaultAuthState()));
      this.p.putUserDoc(id, 'preferences', JSON.stringify({ schemaVersion: SCHEMA_VERSION, settings: {} }));
      return profile;
    });
  }
  /** Insert a profile as is (used by create and by the one-time import). */
  insert(p: UserProfile): void {
    this.p.db
      .prepare('INSERT INTO users (id, name, email, email_norm, phone_no, expertise, schema_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.id, p.name, p.email, normalizeEmail(p.email), p.phoneNo, p.expertise, p.schemaVersion, p.createdAt, p.updatedAt);
  }
  /** Nothing to rebuild: the unique email column is the index. Returns the number of users. */
  async rebuildIndex(): Promise<number> {
    return (this.p.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }
}
// ---------------- auth / preferences / workspace ----------------
class SqlAuth implements AuthRepository {
  constructor(private p: SqliteStorageProvider) {}
  async get(userId: string): Promise<AuthState> {
    assertUserId(userId);
    const d = this.p.getUserDoc(userId, 'auth');
    return d ? ({ ...defaultAuthState(), ...d } as AuthState) : defaultAuthState();
  }
  update<T>(userId: string, fn: (state: AuthState) => T | Promise<T>): Promise<T> {
    return this.p.withUserLock(userId, async () => {
      const state = await this.get(userId);
      const result = await fn(state);
      this.p.putUserDoc(userId, 'auth', JSON.stringify({ ...state, schemaVersion: SCHEMA_VERSION }));
      return result;
    });
  }
}
class SqlPreferences implements PreferenceRepository {
  constructor(private p: SqliteStorageProvider) {}
  async get(userId: string): Promise<Obj | null> {
    assertUserId(userId);
    const d = this.p.getUserDoc(userId, 'preferences');
    return d && typeof d.settings === 'object' && d.settings ? d.settings : null;
  }
  put(userId: string, settings: Obj): Promise<void> {
    return this.p.withUserLock(userId, async () => this.p.putUserDoc(userId, 'preferences', JSON.stringify({ schemaVersion: SCHEMA_VERSION, settings })));
  }
}
class SqlWorkspace implements WorkspaceRepository {
  constructor(private p: SqliteStorageProvider) {}
  async get(userId: string): Promise<Obj | null> {
    assertUserId(userId);
    const d = this.p.getUserDoc(userId, 'workspace');
    return d && typeof d.snapshot === 'object' && d.snapshot ? d.snapshot : null;
  }
  put(userId: string, snapshot: Obj): Promise<void> {
    return this.p.withUserLock(userId, async () => this.p.putUserDoc(userId, 'workspace', JSON.stringify({ schemaVersion: SCHEMA_VERSION, snapshot })));
  }
  clear(userId: string): Promise<void> {
    return this.p.withUserLock(userId, async () => void this.p.db.prepare("DELETE FROM user_docs WHERE user_id = ? AND kind = 'workspace'").run(userId));
  }
}
// ---------------- collections / environments ----------------
export class SqlDocs {
  constructor(protected p: SqliteStorageProvider, protected kind: DocKind) {}
  serialize(id: string, doc: Obj): string {
    const text = JSON.stringify(doc);
    if (Buffer.byteLength(text) > this.p.maxDocBytes) throw new HttpError(413, `The ${this.kind} is larger than the ${fmtBytes(this.p.maxDocBytes)} limit.`);
    void id;
    return text;
  }
  /** Synchronous upsert of an already serialized document (used inside transactions). */
  putSync(userId: string, id: string, name: string, text: string): void {
    assertDocId(id, `${this.kind} id`);
    this.p.db
      .prepare('INSERT INTO docs (user_id, kind, id, name, json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, kind, id) DO UPDATE SET name = excluded.name, json = excluded.json, updated_at = excluded.updated_at')
      .run(userId, this.kind, id, name, text, new Date().toISOString());
  }
  async list(userId: string): Promise<DocListing> {
    assertUserId(userId);
    const items: DocListing['items'] = [];
    const warnings: string[] = [];
    const rows = this.p.db.prepare('SELECT id, json FROM docs WHERE user_id = ? AND kind = ? ORDER BY name, id').all(userId, this.kind) as { id: string; json: string }[];
    for (const r of rows) {
      try {
        const doc = JSON.parse(r.json) as unknown;
        if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new Error(`${this.kind} is not an object.`);
        items.push({ id: r.id, doc: doc as Obj });
      } catch (e) {
        const msg = `Skipped ${this.kind} ${r.id}: ${(e as Error).message}`;
        console.warn(`[molebila] ${msg}`);
        warnings.push(msg);
      }
    }
    return { items, warnings };
  }
  async get(userId: string, id: string): Promise<Obj | null> {
    assertUserId(userId);
    assertDocId(id, `${this.kind} id`);
    const r = this.p.db.prepare('SELECT json FROM docs WHERE user_id = ? AND kind = ? AND id = ?').get(userId, this.kind, id) as { json: string } | undefined;
    if (!r) return null;
    try {
      return JSON.parse(r.json) as Obj;
    } catch {
      throw new HttpError(422, `${this.kind} is corrupted (invalid JSON).`);
    }
  }
  async exists(userId: string, id: string): Promise<boolean> {
    assertUserId(userId);
    assertDocId(id, `${this.kind} id`);
    return !!this.p.db.prepare('SELECT 1 FROM docs WHERE user_id = ? AND kind = ? AND id = ?').get(userId, this.kind, id);
  }
  async put(userId: string, id: string, name: string, doc: Obj): Promise<void> {
    assertDocId(id, `${this.kind} id`);
    const text = this.serialize(id, doc);
    await this.p.withUserLock(userId, async () => this.putSync(userId, id, name, text));
  }
  delete(userId: string, id: string): Promise<boolean> {
    assertDocId(id, `${this.kind} id`);
    return this.p.withUserLock(userId, async () => {
      const r = this.p.db.prepare('DELETE FROM docs WHERE user_id = ? AND kind = ? AND id = ?').run(userId, this.kind, id);
      return Number(r.changes) > 0;
    });
  }
}
export class SqlEnvironments extends SqlDocs implements EnvironmentRepository {
  constructor(p: SqliteStorageProvider) {
    super(p, 'environment');
  }
  async getGlobals(userId: string): Promise<Obj | null> {
    assertUserId(userId);
    const d = this.p.getUserDoc(userId, 'globals');
    return d && typeof d.environment === 'object' && d.environment ? d.environment : null;
  }
  putGlobals(userId: string, doc: Obj): Promise<void> {
    return this.p.withUserLock(userId, async () => this.p.putUserDoc(userId, 'globals', JSON.stringify({ schemaVersion: SCHEMA_VERSION, environment: doc })));
  }
}
