/**
 * Storage contract. Business logic depends only on these interfaces, never on `fs` or paths.
 * To add a backend (S3, SQL, ...) implement `StorageProvider` and register it in `./index.ts`.
 */
import type { TextStore } from './textStore.js';
export type Obj = Record<string, any>;
export type WorkName = 'logs' | 'backups' | 'secrets' | 'code-review' | 'litedba' | 'task' | 'inspector';

export interface UserProfile {
  schemaVersion: number;
  id: string;
  name: string;
  email: string;
  phoneNo: string;
  expertise: string;
  createdAt: string;
  updatedAt: string;
}
export type NewUser = Pick<UserProfile, 'name' | 'email' | 'phoneNo' | 'expertise'>;

export interface OtpState {
  /** HMAC of the code. The code itself is never stored. */
  codeHash: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
}
export interface AuthState {
  schemaVersion: number;
  otp: OtpState | null;
  /** Sessions issued before this epoch-ms are rejected (logout). */
  sessionsValidAfter: number;
  lastLoginAt: string | null;
}

export interface UserRepository {
  /** Creates the user. Returns null when the (normalized) email is already taken. */
  create(input: NewUser): Promise<UserProfile | null>;
  get(userId: string): Promise<UserProfile | null>;
  findIdByEmail(email: string): Promise<string | null>;
  listIds(): Promise<string[]>;
  /** Rebuild `users-index.json` by scanning `users/`. Returns the number of users indexed. */
  rebuildIndex(): Promise<number>;
}

export interface AuthRepository {
  get(userId: string): Promise<AuthState>;
  /** Atomic read-modify-write under the user's write lock. */
  update<T>(userId: string, fn: (state: AuthState) => T | Promise<T>): Promise<T>;
}

export interface PreferenceRepository {
  /** Returns `null` when nothing is stored yet. */
  get(userId: string): Promise<Obj | null>;
  put(userId: string, settings: Obj): Promise<void>;
}

export interface WorkspaceRepository {
  get(userId: string): Promise<Obj | null>;
  put(userId: string, snapshot: Obj): Promise<void>;
  clear(userId: string): Promise<void>;
}

export interface DocEntry {
  id: string;
  doc: Obj;
}
export interface DocListing {
  items: DocEntry[];
  warnings: string[];
}
/** Shared shape of collections and environments: one document per id, name only used for the file label. */
export interface DocRepository {
  list(userId: string): Promise<DocListing>;
  get(userId: string, id: string): Promise<Obj | null>;
  exists(userId: string, id: string): Promise<boolean>;
  put(userId: string, id: string, name: string, doc: Obj): Promise<void>;
  delete(userId: string, id: string): Promise<boolean>;
}
export interface EnvironmentRepository extends DocRepository {
  getGlobals(userId: string): Promise<Obj | null>;
  putGlobals(userId: string, doc: Obj): Promise<void>;
}
export type CollectionRepository = DocRepository;

export type BatchOp =
  | { kind: 'collection' | 'environment'; op: 'put'; id: string; name: string; doc: Obj }
  | { kind: 'collection' | 'environment'; op: 'delete'; id: string }
  | { kind: 'preferences'; op: 'put'; doc: Obj }
  | { kind: 'globals'; op: 'put'; doc: Obj };

export interface StorageProvider {
  readonly name: string;
  readonly users: UserRepository;
  readonly auth: AuthRepository;
  readonly preferences: PreferenceRepository;
  readonly workspace: WorkspaceRepository;
  readonly collections: CollectionRepository;
  readonly environments: EnvironmentRepository;
  /** Create the storage structure and verify it is writable. Throws a clear error otherwise. */
  init(): Promise<void>;
  /** Apply all ops for one user or none (stage, then commit, rollback on failure). */
  applyBatch(userId: string, ops: BatchOp[]): Promise<void>;
  /** Named-text storage for app-wide data that belongs to no user (session secret, migration markers). */
  systemStore(): TextStore;
  /** Named-text storage for one app of one user (request logs, import backups, Task, Secrets, ...). */
  textStore(userId: string, name: WorkName): TextStore;
}
