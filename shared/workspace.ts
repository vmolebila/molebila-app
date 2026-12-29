/** Auto-saved TEST API workspace session. Shared by client (localStorage + PUT) and server (file). */

export const WORKSPACE_VERSION = 1;
export const MAX_WORKSPACE_BYTES = 5 * 1024 * 1024;
const MAX_TABS = 500;

export interface PersistedKV {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
  type?: 'text' | 'json' | 'file';
  fileMime?: string;
}

export interface ResponseMeta {
  ok: boolean;
  status?: number;
  statusText?: string;
  timeMs?: number;
  size?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface PersistedTab {
  uid: string;
  name: string;
  method: string;
  url: string;
  params: PersistedKV[];
  headers: PersistedKV[];
  auth: Record<string, string>;
  body: { mode: string; rawType: string; raw: string; urlencoded: PersistedKV[]; formdata: PersistedKV[] };
  /** HMAC signing settings (optional: older files lack it). */
  hmac?: { enabled?: boolean; clientId?: string; secret?: string; autoTimestamp?: boolean; timestamp?: string; minifyJson?: boolean };
  timeoutMs: number;
  ref?: { collectionId: string; itemId: string };
  dirty: boolean;
  keepBody?: unknown;
  keepAuth?: unknown;
  corsOrigin: string;
  responseMeta?: ResponseMeta;
}

export interface WorkspaceSnapshot {
  version: 1;
  savedAt: number;
  revision: number;
  activeUid: string;
  tabs: PersistedTab[];
  environmentId: string | null;
  collapsed: string[];
  autoSaveToCollection: boolean;
  /** cURL panel options (optional; added in v1.2, older files simply lack it). */
  curl?: { open?: boolean; shell?: string; vars?: string; mask?: boolean; multiline?: boolean };
  /** Timestamp (ms) the Logs panel was last opened, for the "new entries" badge. */
  logsSeenAt?: number;
}

export type SnapshotValidation = { ok: true; snapshot: WorkspaceSnapshot } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Structural validation (shallow on tab contents; the client fills defaults for missing tab fields). */
export function validateSnapshot(input: unknown): SnapshotValidation {
  if (!isObj(input)) return { ok: false, error: 'Workspace must be a JSON object.' };
  if (input.version !== WORKSPACE_VERSION) return { ok: false, error: `Unsupported workspace version "${String(input.version)}".` };
  if (typeof input.savedAt !== 'number' || !Number.isFinite(input.savedAt) || input.savedAt < 0) return { ok: false, error: '"savedAt" must be a timestamp (ms).' };
  if (typeof input.revision !== 'number' || !Number.isInteger(input.revision) || input.revision < 0) return { ok: false, error: '"revision" must be a non-negative integer.' };
  if (!Array.isArray(input.tabs) || input.tabs.length > MAX_TABS) return { ok: false, error: `"tabs" must be an array of at most ${MAX_TABS} tabs.` };
  for (let i = 0; i < input.tabs.length; i++) {
    const t = input.tabs[i];
    if (!isObj(t) || typeof t.uid !== 'string' || !t.uid || typeof t.url !== 'string' || typeof t.method !== 'string') {
      return { ok: false, error: `Tab #${i + 1} is invalid (needs uid, method and url strings).` };
    }
  }
  if (typeof input.activeUid !== 'string') return { ok: false, error: '"activeUid" must be a string.' };
  if (input.environmentId !== null && typeof input.environmentId !== 'string') return { ok: false, error: '"environmentId" must be a string or null.' };
  if (!Array.isArray(input.collapsed) || input.collapsed.some((c) => typeof c !== 'string')) return { ok: false, error: '"collapsed" must be an array of strings.' };
  if (typeof input.autoSaveToCollection !== 'boolean') return { ok: false, error: '"autoSaveToCollection" must be a boolean.' };
  return { ok: true, snapshot: input as unknown as WorkspaceSnapshot };
}

/** Newest by savedAt; ties broken by revision. Invalid/null inputs lose. */
export function pickNewest<T extends { savedAt: number; revision: number }>(...candidates: (T | null | undefined)[]): T | null {
  let best: T | null = null;
  for (const c of candidates) {
    if (!c) continue;
    if (!best || c.savedAt > best.savedAt || (c.savedAt === best.savedAt && c.revision > best.revision)) best = c;
  }
  return best;
}

export const byteLength = (s: string): number => new TextEncoder().encode(s).length;
