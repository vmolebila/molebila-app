import { resolveRequest, type VarMap } from '../../shared/resolver';
import type { WorkspaceSnapshot } from '../../shared/workspace';
import type { CorsResult, Doc, Draft, ProxyResult } from './types';

async function j<T>(res: Response): Promise<T> {
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body (e.g. 204) */
  }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data as T;
}
const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const enc = encodeURIComponent;

export const api = {
  list: () => fetch('/api/collections').then((r) => j<{ collections: Doc[]; warnings: string[] }>(r)),
  create: (name: string) => fetch('/api/collections', json('POST', { name })).then((r) => j<Doc>(r)),
  save: (id: string, doc: Doc) => fetch(`/api/collections/${enc(id)}`, json('PUT', doc)).then((r) => j<Doc>(r)),
  remove: (id: string) => fetch(`/api/collections/${enc(id)}`, { method: 'DELETE' }).then((r) => j<void>(r)),
  duplicate: (id: string) => fetch(`/api/collections/${enc(id)}/duplicate`, { method: 'POST' }).then((r) => j<Doc>(r)),
  importData: (data: unknown) => fetch('/api/collections/import', json('POST', { data })).then((r) => j<Doc>(r)),
  exportUrl: (id: string) => `/api/collections/${enc(id)}/export`,
};

export const envApi = {
  list: () => fetch('/api/environments').then((r) => j<{ environments: Doc[]; warnings: string[] }>(r)),
  create: (name: string) => fetch('/api/environments', json('POST', { name })).then((r) => j<Doc>(r)),
  save: (id: string, env: Doc) => fetch(`/api/environments/${enc(id)}`, json('PUT', env)).then((r) => j<Doc>(r)),
  remove: (id: string) => fetch(`/api/environments/${enc(id)}`, { method: 'DELETE' }).then((r) => j<void>(r)),
  duplicate: (id: string) => fetch(`/api/environments/${enc(id)}/duplicate`, { method: 'POST' }).then((r) => j<Doc>(r)),
  importData: (data: unknown) => fetch('/api/environments/import', json('POST', { data })).then((r) => j<Doc>(r)),
  exportUrl: (id: string) => `/api/environments/${enc(id)}/export`,
  getGlobals: () => fetch('/api/globals').then((r) => j<Doc>(r)),
  saveGlobals: (g: Doc) => fetch('/api/globals', json('PUT', g)).then((r) => j<Doc>(r)),
  globalsExportUrl: () => '/api/globals/export',
};

export const workspaceApi = {
  get: () => fetch('/api/workspace').then((r) => j<{ snapshot: WorkspaceSnapshot | null; notice?: string }>(r)),
  clear: () => fetch('/api/workspace', { method: 'DELETE' }).then((r) => j<void>(r)),
};

export const settingsApi = {
  get: () => fetch('/api/settings').then((r) => j<Doc>(r)),
  update: (patch: Doc) => fetch('/api/settings', json('PUT', patch)).then((r) => j<Doc>(r)),
};

const qs = (params: Record<string, string | number | undefined | null>) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${enc(k)}=${enc(String(v))}`)
    .join('&');

export const logsApi = {
  list: (params: Record<string, string | number | undefined | null>) => fetch(`/api/logs?${qs(params)}`).then((r) => j<{ items: Doc[]; nextCursor: string | null; total: number; warnings: string[] }>(r)),
  get: (id: string) => fetch(`/api/logs/${enc(id)}`).then((r) => j<Doc>(r)),
  remove: (id: string) => fetch(`/api/logs/${enc(id)}`, { method: 'DELETE' }).then((r) => j<void>(r)),
  clear: () => fetch('/api/logs', { method: 'DELETE' }).then((r) => j<void>(r)),
  exportUrl: () => '/api/logs/export',
};

export interface ImportSource {
  files?: { name: string; base64: string }[];
  text?: string;
  backupId?: string;
}

export const dataApi = {
  summary: () => fetch('/api/data/summary').then((r) => j<Doc>(r)),
  exportUrl: (o: { include?: string[]; secrets?: boolean; format?: 'json' | 'zip' } = {}) => `/api/data/export?${qs({ include: o.include?.join(','), secrets: o.secrets ? 1 : 0, format: o.format === 'zip' ? 'zip' : undefined })}`,
  preview: (src: ImportSource) => fetch('/api/data/import/preview', json('POST', src)).then((r) => j<Doc>(r)),
  apply: (src: ImportSource & { strategy: string; replaceWorkspace: boolean; confirm?: string }) => fetch('/api/data/import/apply', json('POST', src)).then((r) => j<Doc>(r)),
  backups: () => fetch('/api/data/backups').then((r) => j<{ backups: Doc[] }>(r)),
  backupUrl: (id: string) => `/api/data/backups/${enc(id)}/download`,
  deleteBackup: (id: string) => fetch(`/api/data/backups/${enc(id)}`, { method: 'DELETE' }).then((r) => j<void>(r)),
};

/** Read a File as base64 (for JSON upload; never executed). */
export async function fileToBase64(f: File): Promise<string> {
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface SendContext {
  environmentId: string | null;
  collectionId?: string;
}

/**
 * Payload for /api/proxy and /api/cors-check. Values keep their raw {{variables}}: the server
 * resolves them with the shared resolver (environment > collection > globals).
 */
export function buildPayload(d: Draft, ctx: SendContext = { environmentId: null }) {
  const kv = (rows: Draft['headers']) => rows.filter((r) => r.key !== '').map((r) => ({ key: r.key, value: r.value, enabled: r.enabled }));
  const formKv = (rows: Draft['headers']) =>
    rows
      .filter((r) => r.key !== '')
      .map((r) => ({ key: r.key, value: r.value, enabled: r.enabled, ...(r.type && r.type !== 'text' ? { type: r.type } : {}), ...(r.type === 'file' ? { fileMime: r.fileMime, fileData: r.fileData } : {}) }));
  return {
    environmentId: ctx.environmentId ?? undefined,
    collectionId: ctx.collectionId,
    // shown in the request log
    meta: { requestName: d.name, collectionId: d.ref?.collectionId, itemId: d.ref?.itemId },
    method: d.method,
    url: d.url.trim(),
    headers: kv(d.headers),
    auth: { type: d.auth.type, token: d.auth.token, username: d.auth.username, password: d.auth.password, key: d.auth.key, value: d.auth.value, in: d.auth.in },
    body: { mode: d.body.mode, rawType: d.body.rawType, raw: d.body.raw, urlencoded: kv(d.body.urlencoded), formdata: formKv(d.body.formdata) },
    hmac: d.hmac.enabled ? { enabled: true, clientId: d.hmac.clientId, secret: d.hmac.secret, autoTimestamp: d.hmac.autoTimestamp, timestamp: d.hmac.timestamp, minifyJson: d.hmac.minifyJson } : undefined,
    timeoutMs: d.timeoutMs,
  };
}

/** Variables that the request uses but that are not defined (client-side preview of the server resolution). */
export function unresolvedIn(d: Draft, vars: VarMap): string[] {
  const p = buildPayload(d);
  const relevant = {
    ...p,
    auth: d.auth.type === 'bearer' ? { token: p.auth.token } : d.auth.type === 'basic' ? { username: p.auth.username, password: p.auth.password } : d.auth.type === 'apikey' ? { key: p.auth.key, value: p.auth.value } : {},
    body: d.body.mode === 'raw' ? { raw: p.body.raw } : d.body.mode === 'urlencoded' ? { urlencoded: p.body.urlencoded } : d.body.mode === 'formdata' ? { formdata: p.body.formdata } : {},
  };
  const r = resolveRequest(relevant, vars);
  return [...new Set([...r.unresolved, ...r.cycles, ...r.tooDeep])].sort();
}

export async function sendRequest(d: Draft, ctx: SendContext, signal?: AbortSignal): Promise<ProxyResult> {
  const res = await fetch('/api/proxy', { ...json('POST', buildPayload(d, ctx)), signal });
  return j<ProxyResult>(res);
}

export async function runCorsCheck(d: Draft, ctx: SendContext, origin: string, signal?: AbortSignal): Promise<CorsResult> {
  const res = await fetch('/api/cors-check', { ...json('POST', { ...buildPayload(d, ctx), origin }), signal });
  return j<CorsResult>(res);
}

/** Trigger a browser download of a same-origin URL. */
export function download(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
