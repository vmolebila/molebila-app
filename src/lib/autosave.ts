import { MAX_WORKSPACE_BYTES, WORKSPACE_VERSION, byteLength, validateSnapshot, type WorkspaceSnapshot } from '../../shared/workspace';

export const LS_KEY = 'molebila.workspace.v1';
export const LS_BACKUP_KEY = `${LS_KEY}.bak`;
export const DEFAULT_DEBOUNCE_MS = 500;
export const KEEPALIVE_LIMIT = 60_000;

export type SnapshotData = Omit<WorkspaceSnapshot, 'version' | 'savedAt' | 'revision'>;

export type SaveState = 'idle' | 'saving' | 'saved' | 'error' | 'too-large';
export interface SaveStatus {
  state: SaveState;
  /** Time the last successful save completed. */
  savedAt?: number;
  message?: string;
}

export interface SaveResult {
  revision: number;
  conflict: boolean;
}
export type SaveTransport = (snapshot: WorkspaceSnapshot, baseRevision: number, opts: { keepalive: boolean }) => Promise<SaveResult>;

export interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

// ---------- serialisation ----------

export type Serialized = { ok: true; text: string; bytes: number } | { ok: false; bytes: number };

export function serializeSnapshot(s: WorkspaceSnapshot, maxBytes = MAX_WORKSPACE_BYTES): Serialized {
  const text = JSON.stringify(s);
  const bytes = byteLength(text);
  return bytes > maxBytes ? { ok: false, bytes } : { ok: true, text, bytes };
}

// ---------- localStorage mirror ----------

export function writeLocal(storage: StorageLike | null | undefined, text: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LS_KEY, text);
    return true;
  } catch {
    return false; // quota exceeded / disabled storage: the server layer still saves
  }
}

export interface LocalRead {
  snapshot: WorkspaceSnapshot | null;
  notice?: string;
}

/** Read the mirror. Corrupted/invalid/oversized data is moved to a backup key and reported once. */
export function readLocal(storage: StorageLike | null | undefined, maxBytes = MAX_WORKSPACE_BYTES): LocalRead {
  if (!storage) return { snapshot: null };
  let text: string | null;
  try {
    text = storage.getItem(LS_KEY);
  } catch {
    return { snapshot: null };
  }
  if (text === null) return { snapshot: null };
  const quarantine = (why: string): LocalRead => {
    try {
      storage.removeItem(LS_KEY);
      if (byteLength(text!) <= maxBytes) storage.setItem(LS_BACKUP_KEY, text!);
    } catch {
      /* ignore */
    }
    return { snapshot: null, notice: `The locally saved workspace could not be restored (${why}). A backup was kept in localStorage "${LS_BACKUP_KEY}".` };
  };
  if (byteLength(text) > maxBytes) return quarantine('larger than 5 MB');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return quarantine('invalid JSON');
  }
  const v = validateSnapshot(parsed);
  return v.ok ? { snapshot: v.snapshot } : quarantine(v.error);
}

// ---------- HTTP transport ----------

export const httpTransport: SaveTransport = async (snapshot, baseRevision, { keepalive }) => {
  const body = JSON.stringify({ snapshot, baseRevision });
  const res = await fetch('/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
    // keepalive lets the request outlive the page (pagehide); browsers cap it at 64 KB.
    keepalive: keepalive && body.length < KEEPALIVE_LIMIT,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      msg = (await res.json()).error || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const data = await res.json();
  return { revision: data.revision, conflict: !!data.conflict };
};

// ---------- AutoSaver ----------

export interface AutoSaverOptions {
  save: SaveTransport;
  storage?: StorageLike | null;
  delay?: number;
  retryDelays?: number[];
  maxBytes?: number;
  now?: () => number;
  onStatus?: (s: SaveStatus) => void;
  onConflict?: () => void;
}

/**
 * Two-layer auto-save:
 *  (a) every `schedule()` writes the snapshot synchronously to localStorage,
 *  (b) a debounced (default 500 ms) PUT to the backend, with retry + backoff on failure.
 */
export class AutoSaver {
  baseRevision = 0;
  lastSavedAt = 0;
  status: SaveStatus = { state: 'idle' };
  private pending: WorkspaceSnapshot | null = null;
  private inflight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private disposed = false;
  private readonly o: Required<Omit<AutoSaverOptions, 'onStatus' | 'onConflict' | 'storage'>> & AutoSaverOptions;

  constructor(opts: AutoSaverOptions) {
    this.o = {
      delay: DEFAULT_DEBOUNCE_MS,
      retryDelays: [1000, 2000, 5000, 10000],
      maxBytes: MAX_WORKSPACE_BYTES,
      now: () => Date.now(),
      ...opts,
    };
  }

  private setStatus(s: SaveStatus) {
    this.status = s;
    this.o.onStatus?.(s);
  }

  /** Record a new state: mirror now, persist to the server after the debounce delay. */
  schedule(data: SnapshotData): WorkspaceSnapshot | null {
    if (this.disposed) return null;
    const snapshot: WorkspaceSnapshot = { version: WORKSPACE_VERSION, savedAt: Math.max(this.o.now(), this.lastSavedAt + 1), revision: this.baseRevision, ...data };
    this.lastSavedAt = snapshot.savedAt;
    const ser = serializeSnapshot(snapshot, this.o.maxBytes);
    if (!ser.ok) {
      this.pending = null;
      this.clearTimer();
      this.setStatus({ state: 'too-large', message: `Workspace is ${(ser.bytes / 1024 / 1024).toFixed(1)} MB (limit 5 MB) and was not saved.` });
      return null;
    }
    writeLocal(this.o.storage, ser.text);
    this.pending = snapshot;
    if (this.status.state !== 'error') this.setStatus({ state: 'saving', savedAt: this.status.savedAt });
    this.clearTimer();
    this.timer = setTimeout(() => void this.flush(), this.o.delay);
    return snapshot;
  }

  /** Send any pending snapshot now (route change, unmount, pagehide, visibilitychange). */
  async flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    this.clearTimer();
    while (this.inflight) await this.inflight;
    if (!this.pending) return;
    const snap = this.pending;
    this.pending = null;
    this.inflight = this.send(snap, opts.keepalive ?? false);
    try {
      await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  private async send(snap: WorkspaceSnapshot, keepalive: boolean) {
    if (this.status.state !== 'error') this.setStatus({ state: 'saving', savedAt: this.status.savedAt });
    try {
      const r = await this.o.save(snap, this.baseRevision, { keepalive });
      this.baseRevision = r.revision;
      this.failures = 0;
      if (r.conflict) this.o.onConflict?.();
      if (this.pending) this.setStatus({ state: 'saving', savedAt: this.o.now() });
      else this.setStatus({ state: 'saved', savedAt: this.o.now() });
    } catch (e) {
      if (!this.pending) this.pending = snap;
      this.failures++;
      this.setStatus({ state: 'error', savedAt: this.status.savedAt, message: (e as Error).message });
      if (!this.disposed) {
        const d = this.o.retryDelays[Math.min(this.failures - 1, this.o.retryDelays.length - 1)];
        this.clearTimer();
        this.timer = setTimeout(() => void this.flush(), d);
      }
    }
  }

  /** True when something is not yet on the server (pending, in flight, or failed). */
  hasUnsaved(): boolean {
    return this.pending !== null || this.inflight !== null || this.status.state === 'error';
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  dispose() {
    this.disposed = true;
    this.clearTimer();
  }
}

export const shouldWarnBeforeUnload = (s: Pick<AutoSaver, 'hasUnsaved'>): boolean => s.hasUnsaved();

interface Listenable {
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/**
 * Flush on `pagehide` and `visibilitychange=hidden` (keepalive), and warn on `beforeunload` only
 * while a snapshot is pending/failed. The returned cleanup flushes too (unmount / route change).
 */
export function installLifecycleFlush(saver: AutoSaver, win: Listenable, doc: Listenable & { visibilityState?: string }): () => void {
  const onHide = () => void saver.flush({ keepalive: true }).catch(() => {});
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') onHide();
  };
  const onBeforeUnload = (e?: { preventDefault?: () => void; returnValue?: unknown }) => {
    void saver.flush({ keepalive: true }).catch(() => {});
    if (shouldWarnBeforeUnload(saver) && e) {
      e.preventDefault?.();
      e.returnValue = '';
    }
  };
  win.addEventListener('pagehide', onHide);
  win.addEventListener('beforeunload', onBeforeUnload as () => void);
  doc.addEventListener('visibilitychange', onVisibility);
  return () => {
    win.removeEventListener('pagehide', onHide);
    win.removeEventListener('beforeunload', onBeforeUnload as () => void);
    doc.removeEventListener('visibilitychange', onVisibility);
    void saver.flush({ keepalive: true }).catch(() => {});
  };
}
