/**
 * Normalized outgoing request: the single description of "what will be sent", used by
 * the backend proxy (server/proxy.ts prepare) and the cURL builder (shared/curl.ts).
 * Pure and dependency free: runs in Node and in the browser.
 */

export class OutgoingError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
const METHOD_SET = new Set<string>(METHODS);
const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export interface KVIn {
  key: string;
  value: string;
  enabled?: boolean;
  /** form-data only */
  type?: string;
  fileMime?: string;
  fileData?: string;
}
export interface OutgoingInput {
  method?: string;
  url?: string;
  headers?: KVIn[];
  auth?: { type?: string; token?: string; username?: string; password?: string; key?: string; value?: string; in?: string };
  body?: { mode?: string; raw?: string; rawType?: string; urlencoded?: KVIn[]; formdata?: KVIn[] };
}

/** Where a header came from: typed by the user, added for auth, or the automatic content type. */
export type HeaderSource = 'user' | 'auth' | 'content-type';
export interface OutHeader {
  key: string;
  value: string;
  source: HeaderSource;
}
export type OutBody =
  | { mode: 'none' }
  | { mode: 'raw'; text: string }
  | { mode: 'urlencoded'; fields: { key: string; value: string }[]; text: string }
  | { mode: 'formdata'; fields: OutFormField[] };
export interface OutFormField {
  key: string;
  value: string;
  /** Part Content-Type (json fields). */
  contentType?: string;
  /** Present for file fields; `value` is then the file name. */
  file?: { name: string; mime: string; data: string };
}

export interface OutAuth {
  type: 'none' | 'bearer' | 'basic' | 'apikey';
  token?: string;
  username?: string;
  password?: string;
  key?: string;
  value?: string;
  in?: 'header' | 'query';
  /** False when the auth did not produce anything (e.g. an explicit Authorization header won). */
  applied: boolean;
}

export interface OutgoingRequest {
  method: string;
  url: string;
  /** False when lenient mode kept an unparsable URL (e.g. raw {{base_url}}/x). */
  urlValid: boolean;
  headers: OutHeader[];
  body: OutBody;
  auth: OutAuth;
}

export function parseTargetUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new OutgoingError('INVALID_URL', 'Please enter a URL.');
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new OutgoingError('INVALID_URL', `"${raw}" is not a valid URL. Include the scheme, e.g. http://127.0.0.1:8080/path`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new OutgoingError('INVALID_URL', `Unsupported protocol "${u.protocol}". Only http and https are supported.`);
  }
  if (!u.hostname) throw new OutgoingError('INVALID_URL', 'The URL has no host.');
  return u;
}

/** UTF-8 safe base64 (btoa exists in browsers and Node >= 16). */
export function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export const RAW_CONTENT_TYPES: Record<string, string> = { json: 'application/json', xml: 'application/xml', text: 'text/plain' };

/**
 * Build the outgoing request. Strict mode (proxy) validates URL, method and headers exactly like
 * before. Lenient mode (cURL preview) never throws on URL/header problems and keeps the text.
 */
export function buildOutgoing(req: OutgoingInput, opts: { lenientUrl?: boolean } = {}): OutgoingRequest {
  const lenient = opts.lenientUrl === true;
  const method = String(req.method ?? 'GET').toUpperCase();
  if (!METHOD_SET.has(method)) throw new OutgoingError('INVALID_METHOD', `Unsupported method "${req.method}".`);

  let url: URL | null = null;
  let urlText = String(req.url ?? '').trim();
  try {
    url = parseTargetUrl(req.url);
  } catch (e) {
    if (!lenient) throw e;
  }

  const headers: OutHeader[] = [];
  const has = (name: string) => headers.some((h) => h.key.toLowerCase() === name.toLowerCase());
  for (const h of req.headers ?? []) {
    if (!h || h.enabled === false || !h.key || !h.key.trim()) continue;
    const key = h.key.trim();
    const value = String(h.value ?? '');
    if (!lenient) {
      if (!TOKEN_RE.test(key)) throw new OutgoingError('INVALID_HEADER', `Invalid header name "${key}".`);
      if (/[\r\n]/.test(value)) throw new OutgoingError('INVALID_HEADER', `Header "${key}" contains a line break.`);
      // HTTP/1.1 header values are Latin-1 bytes; Node refuses anything else.
      if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) throw new OutgoingError('INVALID_HEADER', `Header "${key}" contains characters that cannot be sent in an HTTP header (use ASCII or percent-encode the value).`);
    }
    headers.push({ key, value, source: 'user' });
  }

  const a = req.auth ?? {};
  const type = (['bearer', 'basic', 'apikey'] as const).includes(a.type as never) ? (a.type as OutAuth['type']) : 'none';
  const auth: OutAuth = { type, applied: false };
  if (type === 'bearer') {
    auth.token = a.token ?? '';
    if (!has('authorization') && a.token) {
      headers.push({ key: 'Authorization', value: `Bearer ${a.token}`, source: 'auth' });
      auth.applied = true;
    }
  } else if (type === 'basic') {
    auth.username = a.username ?? '';
    auth.password = a.password ?? '';
    if (!has('authorization')) {
      headers.push({ key: 'Authorization', value: 'Basic ' + base64Utf8(`${auth.username}:${auth.password}`), source: 'auth' });
      auth.applied = true;
    }
  } else if (type === 'apikey' && a.key) {
    auth.key = a.key;
    auth.value = a.value ?? '';
    auth.in = a.in === 'query' ? 'query' : 'header';
    if (auth.in === 'query') {
      const pair = `${encodeURIComponent(a.key)}=${encodeURIComponent(a.value ?? '')}`;
      if (url) url.search = url.search && url.search !== '?' ? `${url.search}&${pair}` : `?${pair}`;
      else urlText = urlText + (urlText.includes('?') ? (urlText.endsWith('?') || urlText.endsWith('&') ? '' : '&') : '?') + pair;
      auth.applied = true;
    } else if (!has(a.key)) {
      headers.push({ key: a.key, value: a.value ?? '', source: 'auth' });
      auth.applied = true;
    }
  } else if (type === 'apikey') {
    auth.type = 'apikey';
  }

  let body: OutBody = { mode: 'none' };
  const b = req.body;
  if (b && b.mode && b.mode !== 'none' && method !== 'GET' && method !== 'HEAD') {
    if (b.mode === 'raw') {
      body = { mode: 'raw', text: b.raw ?? '' };
      if (!has('content-type')) headers.push({ key: 'Content-Type', value: RAW_CONTENT_TYPES[b.rawType ?? 'text'] ?? 'text/plain', source: 'content-type' });
    } else if (b.mode === 'urlencoded') {
      const fields = (b.urlencoded ?? []).filter((x) => x && x.enabled !== false && x.key).map((x) => ({ key: x.key, value: x.value ?? '' }));
      body = { mode: 'urlencoded', fields, text: fields.map((x) => `${encodeURIComponent(x.key)}=${encodeURIComponent(x.value)}`).join('&') };
      if (!has('content-type')) headers.push({ key: 'Content-Type', value: 'application/x-www-form-urlencoded', source: 'content-type' });
    } else if (b.mode === 'formdata') {
      // Content-Type with the multipart boundary is added by the sender (proxy) or by curl itself.
      const fields: OutFormField[] = [];
      for (const x of b.formdata ?? []) {
        if (!x || x.enabled === false || !x.key) continue;
        const value = x.value ?? '';
        if (x.type === 'file') {
          if (!x.fileData && !lenient) throw new OutgoingError('FILE_MISSING', `Form-data field "${x.key}" has no file. Choose the file again.`);
          fields.push({ key: x.key, value, file: { name: value || 'file', mime: x.fileMime || 'application/octet-stream', data: x.fileData ?? '' } });
        } else if (x.type === 'json') fields.push({ key: x.key, value, contentType: 'application/json' });
        else fields.push({ key: x.key, value });
      }
      body = { mode: 'formdata', fields };
    }
  }

  return { method, url: url ? url.toString() : urlText, urlValid: url !== null, headers, body, auth };
}

// ---------- CORS helpers shared by the checker and the "Copy preflight as cURL" button ----------

export const SAFE_METHODS = new Set(['GET', 'HEAD', 'POST']);
const SAFELISTED = new Set(['accept', 'accept-language', 'content-language']);
const SAFE_CT = /^(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i;
// Headers browsers do not let scripts set (never part of Access-Control-Request-Headers).
const FORBIDDEN = new Set([
  'host', 'content-length', 'origin', 'user-agent', 'cookie', 'connection', 'accept-encoding', 'referer',
  'access-control-request-method', 'access-control-request-headers', 'upgrade', 'te', 'transfer-encoding', 'keep-alive', 'date', 'dnt',
]);

export function nonSafelistedHeaders(headers: Record<string, string | string[]> | OutHeader[]): string[] {
  const entries: [string, string][] = Array.isArray(headers) ? headers.map((h) => [h.key, h.value]) : Object.entries(headers).map(([k, v]) => [k, String(v)]);
  const out = new Set<string>();
  for (const [k, v] of entries) {
    const n = k.toLowerCase();
    if (FORBIDDEN.has(n) || n.startsWith('sec-') || n.startsWith('proxy-')) continue;
    if (SAFELISTED.has(n)) continue;
    if (n === 'content-type' && SAFE_CT.test(String(v))) continue;
    out.add(n);
  }
  return [...out].sort();
}
