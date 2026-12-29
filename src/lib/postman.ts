import { emptyKV, mkKV, paramsFromUrl, splitUrl, uid } from './kv';
import type { AuthState, BodyState, Doc, Draft, HmacState, KV, Method } from './types';
import { METHODS } from './types';

export const SCHEMA_V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

export const defaultAuth = (): AuthState => ({ type: 'none', token: '', username: '', password: '', key: '', value: '', in: 'header' });
export const defaultHmac = (): HmacState => ({ enabled: false, clientId: '', secret: '', autoTimestamp: true, timestamp: '', minifyJson: true });
export const defaultBody = (): BodyState => ({ mode: 'none', rawType: 'json', raw: '', urlencoded: [emptyKV()], formdata: [emptyKV()] });

export function newDraft(origin: string, partial: Partial<Draft> = {}): Draft {
  return {
    uid: uid(),
    name: 'Untitled Request',
    method: 'GET',
    url: '',
    params: [emptyKV()],
    headers: [emptyKV()],
    auth: defaultAuth(),
    body: defaultBody(),
    hmac: defaultHmac(),
    timeoutMs: 30000,
    dirty: false,
    sending: false,
    corsOrigin: origin,
    corsSending: false,
    ...partial,
  };
}

// ---------- draft -> Postman item ----------

const kvOut = (rows: KV[], extra: Doc = {}) =>
  rows
    .filter((r) => r.key !== '' || r.value !== '')
    .map((r) => ({ key: r.key, value: r.value, ...extra, ...(r.enabled ? {} : { disabled: true }) }));

function urlObject(raw: string, params: KV[]): Doc {
  const { base } = splitUrl(raw);
  const out: Doc = { raw };
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/]*)(\/.*)?$/.exec(base);
  if (m) {
    out.protocol = m[1];
    const hostPort = m[2];
    const pi = hostPort.lastIndexOf(':');
    const host = pi > 0 && /^\d+$/.test(hostPort.slice(pi + 1)) ? hostPort.slice(0, pi) : hostPort;
    if (host !== hostPort) out.port = hostPort.slice(pi + 1);
    out.host = host.split('.');
    if (m[3]) out.path = m[3].slice(1).split('/');
  }
  const q = kvOut(params);
  if (q.length) out.query = q;
  return out;
}

function bodyOut(b: BodyState): Doc | undefined {
  if (b.mode === 'raw') {
    return { mode: 'raw', raw: b.raw, options: { raw: { language: b.rawType === 'text' ? 'text' : b.rawType } } };
  }
  if (b.mode === 'urlencoded') return { mode: 'urlencoded', urlencoded: kvOut(b.urlencoded) };
  if (b.mode === 'formdata') {
    return {
      mode: 'formdata',
      formdata: b.formdata
        .filter((r) => r.key !== '' || r.value !== '')
        .map((r) => ({
          key: r.key,
          ...(r.type === 'file' ? { type: 'file', src: r.value } : { value: r.value, type: 'text', ...(r.type === 'json' ? { contentType: 'application/json' } : {}) }),
          ...(r.enabled ? {} : { disabled: true }),
        })),
    };
  }
  return undefined;
}

function authOut(a: AuthState): Doc | undefined {
  const f = (key: string, value: string) => ({ key, value, type: 'string' });
  if (a.type === 'bearer') return { type: 'bearer', bearer: [f('token', a.token)] };
  if (a.type === 'basic') return { type: 'basic', basic: [f('username', a.username), f('password', a.password)] };
  if (a.type === 'apikey') return { type: 'apikey', apikey: [f('key', a.key), f('value', a.value), f('in', a.in)] };
  return undefined;
}

/** Build the managed parts of a request; merges into `orig` so unknown fields survive. */
export function draftToItem(d: Draft, orig?: Doc): Doc {
  const origReq: Doc = orig && typeof orig.request === 'object' && orig.request ? orig.request : {};
  const request: Doc = { ...origReq, method: d.method };
  const headers = kvOut(d.headers);
  request.header = headers;
  const origUrl = typeof origReq.url === 'object' && origReq.url ? origReq.url : {};
  const newUrl = urlObject(d.url, d.params);
  // keep unknown url fields (e.g. variable), but never stale structured parts
  const { protocol: _p, host: _h, port: _po, path: _pa, query: _q, raw: _r, ...extras } = origUrl as Doc;
  request.url = { ...extras, ...newUrl };

  const body = bodyOut(d.body);
  if (body) request.body = body;
  else if (d.keepBody) request.body = d.keepBody;
  else delete request.body;

  const auth = authOut(d.auth);
  if (auth) request.auth = auth;
  else if (d.keepAuth) request.auth = d.keepAuth;
  else if (d.auth.type === 'none' && origReq.auth && !d.keepAuth) request.auth = { type: 'noauth' };
  else delete request.auth;

  return { ...(orig ?? {}), id: orig?.id ?? uid(), name: d.name, request };
}

// ---------- Postman item -> draft ----------

const getKV = (arr: unknown, key: string): string => {
  if (!Array.isArray(arr)) return '';
  const e = arr.find((x) => x && x.key === key);
  return e && e.value != null ? String(e.value) : '';
};

function rawUrl(u: unknown): string {
  if (typeof u === 'string') return u;
  if (!u || typeof u !== 'object') return '';
  const o = u as Doc;
  if (typeof o.raw === 'string') return o.raw;
  const host = Array.isArray(o.host) ? o.host.join('.') : String(o.host ?? '');
  const path = Array.isArray(o.path) ? o.path.join('/') : String(o.path ?? '');
  const port = o.port ? `:${o.port}` : '';
  const q = Array.isArray(o.query) ? o.query.filter((x: Doc) => !x.disabled).map((x: Doc) => `${x.key}=${x.value ?? ''}`).join('&') : '';
  return `${o.protocol ? o.protocol + '://' : ''}${host}${port}${path ? '/' + path : ''}${q ? '?' + q : ''}`;
}

const toKV = (arr: unknown): KV[] =>
  Array.isArray(arr)
    ? arr
        .filter((x) => x && typeof x === 'object' && (x.type === undefined || x.type === 'text' || x.type === 'default'))
        .map((x) => mkKV(String(x.key ?? ''), x.value == null ? '' : String(x.value), !x.disabled))
    : [];

export function itemToDraft(item: Doc, ref: { collectionId: string; itemId: string }, origin: string): Draft {
  const req: Doc = typeof item.request === 'object' && item.request ? item.request : {};
  const method = (METHODS as string[]).includes(String(req.method).toUpperCase()) ? (String(req.method).toUpperCase() as Method) : 'GET';
  const url = rawUrl(req.url);

  let params: KV[];
  if (req.url && typeof req.url === 'object' && Array.isArray(req.url.query)) {
    params = toKV(req.url.query);
    // keep in sync with the raw URL: enabled params must match the URL text
    const fromUrl = paramsFromUrl(url, params);
    params = fromUrl;
  } else {
    params = paramsFromUrl(url, []);
  }

  const headers = toKV(req.header);

  const body = defaultBody();
  let keepBody: unknown;
  const b: Doc | undefined = req.body;
  if (b && typeof b === 'object' && b.mode) {
    if (b.mode === 'raw') {
      body.mode = 'raw';
      body.raw = String(b.raw ?? '');
      const lang = b?.options?.raw?.language;
      body.rawType = lang === 'json' ? 'json' : lang === 'xml' ? 'xml' : lang === 'text' ? 'text' : looksJson(body.raw) ? 'json' : 'text';
    } else if (b.mode === 'urlencoded') {
      body.mode = 'urlencoded';
      body.urlencoded = toKV(b.urlencoded);
    } else if (b.mode === 'formdata') {
      body.mode = 'formdata';
      body.formdata = Array.isArray(b.formdata)
        ? b.formdata
            .filter((x: Doc) => x && typeof x === 'object')
            .map((x: Doc) => {
              if (x.type === 'file') {
                const src = Array.isArray(x.src) ? String(x.src[0] ?? '') : String(x.src ?? '');
                return { ...mkKV(String(x.key ?? ''), src.split(/[\\/]/).pop() ?? '', !x.disabled), type: 'file' as const };
              }
              const kv = mkKV(String(x.key ?? ''), x.value == null ? '' : String(x.value), !x.disabled);
              return /json/i.test(String(x.contentType ?? '')) ? { ...kv, type: 'json' as const } : kv;
            })
        : [];
    } else {
      keepBody = b; // graphql, file, ...
    }
  }

  const auth = defaultAuth();
  let keepAuth: unknown;
  const a: Doc | undefined = req.auth;
  if (a && typeof a === 'object' && a.type && a.type !== 'noauth') {
    if (a.type === 'bearer') {
      auth.type = 'bearer';
      auth.token = getKV(a.bearer, 'token');
    } else if (a.type === 'basic') {
      auth.type = 'basic';
      auth.username = getKV(a.basic, 'username');
      auth.password = getKV(a.basic, 'password');
    } else if (a.type === 'apikey') {
      auth.type = 'apikey';
      auth.key = getKV(a.apikey, 'key');
      auth.value = getKV(a.apikey, 'value');
      auth.in = getKV(a.apikey, 'in') === 'query' ? 'query' : 'header';
    } else keepAuth = a;
  }

  const d = newDraft(origin, {
    name: String(item.name ?? 'Untitled'),
    method,
    url,
    params,
    headers,
    body,
    auth,
    ref,
    keepBody: keepBody && body.mode === 'none' ? keepBody : undefined,
    keepAuth,
  });
  d.params = d.params.length ? d.params : [emptyKV()];
  return d;
}

function looksJson(s: string): boolean {
  const t = s.trim();
  return (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'));
}
