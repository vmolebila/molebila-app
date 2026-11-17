/**
 * Redaction for the request log. Always applied BEFORE an entry is persisted
 * (unless the user enabled "Store sensitive values in log").
 */

export const MASK = '••••••';

const SENSITIVE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key']);
const SENSITIVE_HEADER_RE = /token|secret|api-key/i;
const SENSITIVE_QUERY = new Set(['api_key', 'apikey', 'token', 'access_token', 'key', 'secret', 'password']);

export interface RedactContext {
  /** Resolved values of secret-type variables (any occurrence is masked). */
  secrets: string[];
  /** Extra header names to mask (e.g. a custom API-key auth header), lower case. */
  headers?: string[];
  /** Extra query parameter names to mask (e.g. a custom API-key query name), lower case. */
  query?: string[];
}

export function isSensitiveHeader(name: string, extra: string[] = []): boolean {
  const n = name.toLowerCase();
  return SENSITIVE_HEADERS.has(n) || SENSITIVE_HEADER_RE.test(n) || extra.includes(n);
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** Mask sensitive query values and a password in the user-info part. Works on raw ({{...}}) URLs too. */
export function redactUrl(url: string, extraQuery: string[] = []): string {
  if (!url) return url;
  let out = url.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#@:]*:)([^/?#@]*)@/i, (_m, pre) => `${pre}${MASK}@`);
  const hash = out.indexOf('#');
  const q = out.indexOf('?');
  if (q < 0 || (hash >= 0 && hash < q)) return out; // "?" inside the fragment is not a query
  const h = hash;
  const query = out.slice(q + 1, h < 0 ? undefined : h);
  const rest = h < 0 ? '' : out.slice(h);
  const red = query
    .split('&')
    .map((pair) => {
      const i = pair.indexOf('=');
      const k = i < 0 ? pair : pair.slice(0, i);
      const name = safeDecode(k).toLowerCase();
      return i >= 0 && (SENSITIVE_QUERY.has(name) || extraQuery.includes(name)) ? `${k}=${MASK}` : pair;
    })
    .join('&');
  out = out.slice(0, q + 1) + red + rest;
  return out;
}

/** Replace every occurrence of every secret (plain, URL-encoded and form-encoded forms). */
export function scrubSecrets(text: string, secrets: string[]): string {
  if (!text || secrets.length === 0) return text;
  const forms = new Set<string>();
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length === 0) continue;
    forms.add(s);
    forms.add(encodeURIComponent(s));
    forms.add(encodeURIComponent(s).replace(/%20/g, '+'));
  }
  let out = text;
  for (const f of [...forms].sort((a, b) => b.length - a.length)) out = out.split(f).join(MASK);
  return out;
}

interface KV {
  key: string;
  value: string;
  [k: string]: unknown;
}

const VAR_ONLY = /^\s*\{\{[^{}]+\}\}\s*$/;

/**
 * Mask sensitive header values. With `keepVarRefs`, a value that is only a {{variable}} reference
 * is kept (it is not a secret, and "Open in new tab" needs it to rebuild the request).
 */
export function redactHeaders(headers: KV[] | undefined, ctx: RedactContext, keepVarRefs = false): KV[] | undefined {
  if (!headers) return headers;
  return headers.map((h) => {
    const value = String(h.value ?? '');
    const sensitive = isSensitiveHeader(h.key, ctx.headers) && !(keepVarRefs && VAR_ONLY.test(value));
    return { ...h, key: scrubSecrets(h.key, ctx.secrets), value: sensitive ? MASK : scrubSecrets(value, ctx.secrets) };
  });
}

const scrubKV = (rows: KV[] | undefined, ctx: RedactContext) =>
  rows?.map((r) => ({ ...r, key: scrubSecrets(r.key, ctx.secrets), value: scrubSecrets(String(r.value ?? ''), ctx.secrets) }));

/** Redact a log entry (returns a new object). `redacted` tells whether anything changed. */
export function redactEntry<T extends Record<string, any>>(entry: T, ctx: RedactContext): { entry: T; redacted: boolean } {
  const before = JSON.stringify(entry);
  const e: Record<string, any> = structuredClone(entry);
  const url = (u: unknown) => (typeof u === 'string' ? scrubSecrets(redactUrl(u, ctx.query), ctx.secrets) : u);
  e.rawUrl = url(e.rawUrl);
  e.resolvedUrl = url(e.resolvedUrl);
  if (e.request) {
    e.request.headers = redactHeaders(e.request.headers, ctx);
    if (typeof e.request.body === 'string') e.request.body = scrubSecrets(e.request.body, ctx.secrets);
  }
  if (e.response) {
    e.response.headers = redactHeaders(e.response.headers, ctx);
    if (typeof e.response.body === 'string') e.response.body = scrubSecrets(e.response.body, ctx.secrets);
  }
  if (e.error?.message) e.error.message = scrubSecrets(redactUrl(String(e.error.message), ctx.query), ctx.secrets);
  if (e.draft) {
    e.draft.url = url(e.draft.url);
    e.draft.headers = redactHeaders(e.draft.headers, ctx, true);
    if (e.draft.body) {
      if (typeof e.draft.body.raw === 'string') e.draft.body.raw = scrubSecrets(e.draft.body.raw, ctx.secrets);
      e.draft.body.urlencoded = scrubKV(e.draft.body.urlencoded, ctx);
      e.draft.body.formdata = scrubKV(e.draft.body.formdata, ctx);
    }
  }
  const redacted = JSON.stringify(e) !== before;
  return { entry: e as T, redacted };
}
