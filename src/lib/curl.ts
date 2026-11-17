import { buildCurlDetailed, type CurlResult, type Shell } from '../../shared/curl';
import { buildOutgoing, nonSafelistedHeaders, type OutgoingInput, type OutgoingRequest } from '../../shared/outgoing';
import { resolveRequest, secretValues, type VarMap } from '../../shared/resolver';
import { buildPayload } from './api';
import type { Draft } from './types';

export interface CurlPrefs {
  open: boolean;
  shell: Shell;
  vars: 'resolved' | 'raw';
  mask: boolean;
  multiline: boolean;
}
export const DEFAULT_CURL_PREFS: CurlPrefs = { open: false, shell: 'bash', vars: 'resolved', mask: true, multiline: true };

export function normalizeCurlPrefs(v: unknown): CurlPrefs {
  const p = (v && typeof v === 'object' ? v : {}) as Partial<CurlPrefs>;
  return {
    open: p.open === true,
    shell: p.shell === 'cmd' || p.shell === 'powershell' ? p.shell : 'bash',
    vars: p.vars === 'raw' ? 'raw' : 'resolved',
    mask: p.mask !== false,
    multiline: p.multiline !== false,
  };
}

/** Same normalized request the proxy builds (resolved with the active variables, or raw). */
export function outgoingFor(d: Draft, vars: VarMap, mode: 'resolved' | 'raw'): OutgoingRequest {
  const payload = buildPayload(d) as OutgoingInput;
  const input = mode === 'resolved' ? resolveRequest(payload, vars).request : payload;
  return buildOutgoing(input, { lenientUrl: true });
}

const maskOpts = (prefs: CurlPrefs, vars: VarMap) => (prefs.mask ? { secrets: secretValues(vars), credentials: true } : undefined);

export function draftCurl(d: Draft, vars: VarMap, prefs: CurlPrefs): CurlResult {
  return buildCurlDetailed(outgoingFor(d, vars, prefs.vars), { shell: prefs.shell, multiline: prefs.multiline, mask: maskOpts(prefs, vars) });
}

/** `curl -i --request OPTIONS` with Origin, Access-Control-Request-Method/-Headers, like the CORS checker sends. */
export function corsPreflightCurl(d: Draft, vars: VarMap, origin: string, prefs: CurlPrefs): string {
  const o = outgoingFor(d, vars, 'resolved');
  const requested = nonSafelistedHeaders(o.headers);
  const pre: OutgoingRequest = {
    method: 'OPTIONS',
    url: o.url,
    urlValid: o.urlValid,
    headers: [
      { key: 'Origin', value: origin, source: 'user' },
      { key: 'Access-Control-Request-Method', value: o.method, source: 'user' },
      ...(requested.length ? [{ key: 'Access-Control-Request-Headers', value: requested.join(','), source: 'user' as const }] : []),
    ],
    body: { mode: 'none' },
    auth: { type: 'none', applied: false },
  };
  return buildCurlDetailed(pre, { shell: prefs.shell, multiline: prefs.multiline, flags: ['-i'], location: false, mask: maskOpts(prefs, vars) }).command;
}

export function corsActualCurl(d: Draft, vars: VarMap, origin: string, prefs: CurlPrefs): string {
  const o = outgoingFor(d, vars, 'resolved');
  const withOrigin: OutgoingRequest = { ...o, headers: [...o.headers, { key: 'Origin', value: origin, source: 'user' }] };
  return buildCurlDetailed(withOrigin, { shell: prefs.shell, multiline: prefs.multiline, flags: ['-i'], location: false, mask: maskOpts(prefs, vars) }).command;
}

const SKIP_LOG_HEADERS = new Set(['content-length', 'accept-encoding', 'host', 'connection']);

/** cURL for what was actually sent, rebuilt from a log entry (values already redacted by the server). */
export function logEntryCurl(e: { method: string; resolvedUrl: string; request?: { headers?: { key: string; value: string }[]; body?: string } }, prefs: Pick<CurlPrefs, 'shell' | 'multiline'>): string {
  const body = e.request?.body;
  const o: OutgoingRequest = {
    method: e.method,
    url: e.resolvedUrl,
    urlValid: true,
    headers: (e.request?.headers ?? []).filter((h) => !SKIP_LOG_HEADERS.has(h.key.toLowerCase())).map((h) => ({ key: h.key, value: h.value, source: 'user' as const })),
    body: body && e.method !== 'GET' && e.method !== 'HEAD' ? { mode: 'raw', text: body } : { mode: 'none' },
    auth: { type: 'none', applied: false },
  };
  return buildCurlDetailed(o, { shell: prefs.shell, multiline: prefs.multiline }).command;
}
