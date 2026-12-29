import type { PersistedKV, PersistedTab, ResponseMeta, WorkspaceSnapshot } from '../../shared/workspace';
import { normalizeCurlPrefs, type CurlPrefs } from './curl';
import { emptyKV, uid, withTrailingEmpty } from './kv';
import { defaultAuth, defaultBody, defaultHmac, newDraft } from './postman';
import { METHODS, type AuthState, type BodyState, type Draft, type KV, type Method, type ProxyResult } from './types';

export function responseMeta(r: ProxyResult | undefined): ResponseMeta | undefined {
  if (!r) return undefined;
  if (r.ok) return { ok: true, status: r.status, statusText: r.statusText, timeMs: r.timeMs, size: r.size };
  return { ok: false, errorCode: r.error.code, errorMessage: r.error.message.slice(0, 500) };
}

const kvOut = (rows: KV[]): PersistedKV[] =>
  rows.map((r) => ({ id: r.id, key: r.key, value: r.value, enabled: r.enabled, ...(r.type && r.type !== 'text' ? { type: r.type } : {}), ...(r.type === 'file' && r.fileMime ? { fileMime: r.fileMime } : {}) }));

/** Draft -> persisted tab. Response bodies are never persisted (metadata only). */
export function draftToTab(d: Draft): PersistedTab {
  return {
    uid: d.uid,
    name: d.name,
    method: d.method,
    url: d.url,
    params: kvOut(d.params),
    headers: kvOut(d.headers),
    auth: { ...d.auth },
    body: { mode: d.body.mode, rawType: d.body.rawType, raw: d.body.raw, urlencoded: kvOut(d.body.urlencoded), formdata: kvOut(d.body.formdata) },
    hmac: { ...d.hmac },
    timeoutMs: d.timeoutMs,
    ...(d.ref ? { ref: { ...d.ref } } : {}),
    dirty: d.dirty,
    ...(d.keepBody !== undefined ? { keepBody: d.keepBody } : {}),
    ...(d.keepAuth !== undefined ? { keepAuth: d.keepAuth } : {}),
    corsOrigin: d.corsOrigin,
    ...(d.response ? { responseMeta: responseMeta(d.response) } : d.restoredMeta ? { responseMeta: d.restoredMeta } : {}),
  };
}

const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);

function kvIn(rows: unknown, trailing = true): KV[] {
  const out: KV[] = Array.isArray(rows)
    ? rows
        .filter((r) => r && typeof r === 'object')
        .map((r) => {
          const t = (r as KV).type;
          const type = t === 'json' || t === 'file' ? t : undefined;
          return {
            id: str((r as KV).id) || uid(),
            key: str((r as KV).key),
            value: str((r as KV).value),
            enabled: (r as KV).enabled !== false,
            ...(type ? { type } : {}),
            ...(type === 'file' && str((r as KV).fileMime) ? { fileMime: str((r as KV).fileMime) } : {}),
          };
        })
    : [];
  return trailing ? withTrailingEmpty(out) : out;
}

/** Persisted tab -> Draft, filling defaults for anything missing or malformed. */
export function tabToDraft(t: PersistedTab, origin: string): Draft {
  const method = (METHODS as string[]).includes(String(t.method).toUpperCase()) ? (String(t.method).toUpperCase() as Method) : 'GET';
  const a = (t.auth && typeof t.auth === 'object' ? t.auth : {}) as Partial<AuthState>;
  const auth: AuthState = { ...defaultAuth() };
  for (const k of ['token', 'username', 'password', 'key', 'value'] as const) auth[k] = str(a[k]);
  auth.type = (['none', 'bearer', 'basic', 'apikey'] as const).includes(a.type as never) ? (a.type as AuthState['type']) : 'none';
  auth.in = a.in === 'query' ? 'query' : 'header';
  const b = (t.body && typeof t.body === 'object' ? t.body : {}) as Partial<Record<keyof BodyState, unknown>>;
  const body: BodyState = {
    ...defaultBody(),
    mode: (['none', 'raw', 'urlencoded', 'formdata'] as const).includes(b.mode as never) ? (b.mode as BodyState['mode']) : 'none',
    rawType: (['json', 'text', 'xml'] as const).includes(b.rawType as never) ? (b.rawType as BodyState['rawType']) : 'json',
    raw: str(b.raw),
    urlencoded: kvIn(b.urlencoded),
    formdata: kvIn(b.formdata),
  };
  const ref =
    t.ref && typeof t.ref === 'object' && typeof t.ref.collectionId === 'string' && typeof t.ref.itemId === 'string' ? { collectionId: t.ref.collectionId, itemId: t.ref.itemId } : undefined;
  const h = (t.hmac && typeof t.hmac === 'object' ? t.hmac : {}) as NonNullable<PersistedTab['hmac']>;
  const hmac = { ...defaultHmac(), enabled: h.enabled === true, clientId: str(h.clientId), secret: str(h.secret), autoTimestamp: h.autoTimestamp !== false, timestamp: str(h.timestamp), minifyJson: h.minifyJson !== false };
  const timeout = Number(t.timeoutMs);
  return newDraft(origin, {
    uid: t.uid,
    name: str(t.name, 'Untitled Request') || 'Untitled Request',
    method,
    url: str(t.url),
    params: kvIn(t.params),
    headers: kvIn(t.headers),
    auth,
    body,
    hmac,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 300000) : 30000,
    ref,
    dirty: t.dirty === true,
    keepBody: t.keepBody,
    keepAuth: t.keepAuth,
    corsOrigin: str(t.corsOrigin) || origin,
    restoredMeta: t.responseMeta && typeof t.responseMeta === 'object' ? t.responseMeta : undefined,
  });
}

export interface RestoredSession {
  tabs: Draft[];
  activeUid: string;
  environmentId: string | null;
  collapsed: string[];
  autoSaveToCollection: boolean;
  curl: CurlPrefs;
  logsSeenAt: number;
}

export function restoreSession(s: WorkspaceSnapshot, origin: string): RestoredSession {
  const seen = new Set<string>();
  const tabs = s.tabs
    .map((t) => tabToDraft(t, origin))
    .filter((d) => (seen.has(d.uid) ? false : (seen.add(d.uid), true)));
  if (tabs.length === 0) tabs.push(newDraft(origin));
  const activeUid = tabs.some((t) => t.uid === s.activeUid) ? s.activeUid : tabs[0].uid;
  return {
    tabs,
    activeUid,
    environmentId: typeof s.environmentId === 'string' && s.environmentId ? s.environmentId : null,
    collapsed: s.collapsed.filter((c) => typeof c === 'string'),
    autoSaveToCollection: s.autoSaveToCollection === true,
    curl: normalizeCurlPrefs(s.curl),
    logsSeenAt: typeof s.logsSeenAt === 'number' && Number.isFinite(s.logsSeenAt) ? s.logsSeenAt : 0,
  };
}

export const emptyRow = emptyKV;
