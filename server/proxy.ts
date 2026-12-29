import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { createHmac, randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Router } from 'express';
import { buildVarMap, resolveRequest, secretValues, type Resolution, type Scopes } from '../shared/resolver.js';
import { headerList, type LogInput, type RequestLogger } from './logs.js';
import type { RedactContext } from './redact.js';
import { OutgoingError, base64Utf8, buildOutgoing, parseTargetUrl, type OutgoingRequest } from '../shared/outgoing.js';

export const DEFAULT_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 300_000;
export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

export interface KV {
  key: string;
  value: string;
  enabled?: boolean;
  type?: string;
  fileMime?: string;
  fileData?: string;
}
export interface BodySpec {
  mode?: 'none' | 'raw' | 'urlencoded' | 'formdata';
  raw?: string;
  rawType?: 'json' | 'text' | 'xml';
  urlencoded?: KV[];
  formdata?: KV[];
}
export interface AuthSpec {
  type?: 'none' | 'bearer' | 'basic' | 'apikey';
  token?: string;
  username?: string;
  password?: string;
  key?: string;
  value?: string;
  in?: 'header' | 'query';
}
/** HMAC-SHA256 signing of the outgoing request (see `signHmac`). */
export interface HmacSpec {
  enabled?: boolean;
  clientId?: string;
  secret?: string;
  /** true (default): the current UTC time at send. false: `timestamp` exactly as given. */
  autoTimestamp?: boolean;
  timestamp?: string;
  /** Minify a JSON raw body before signing and sending. */
  minifyJson?: boolean;
}
export interface ProxyRequest {
  hmac?: HmacSpec;
  method?: string;
  url?: string;
  headers?: KV[];
  auth?: AuthSpec;
  body?: BodySpec;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Same class as the shared builder's error, so `instanceof ProxyError` covers both. */
export const ProxyError = OutgoingError;
export type ProxyError = OutgoingError;

export const parseTarget = parseTargetUrl;

export interface Prepared {
  method: string;
  url: URL;
  headers: Record<string, string | string[]>;
  body?: Buffer;
  /** The normalized request (shared with the cURL builder and the request log). */
  outgoing: OutgoingRequest;
  /** x-signature value when HMAC signing is on. */
  hmacSignature?: string;
}

/**
 * HMAC-SHA256 as the NONCIS gateway expects it:
 *   canonical = METHOD \n path+query \n timestamp \n body      (body: UTF-8 text of the bytes sent, CRLF -> LF; empty without a body)
 *   x-signature = hex(HMAC_SHA256(secret, canonical))
 * Adds x-client-id, x-timestamp and x-signature (replacing any header with those names).
 */
export function signHmac(h: HmacSpec, method: string, url: URL, body: Buffer | undefined, headers: Record<string, string | string[]>, now = new Date()): { canonical: string; timestamp: string; signature: string } {
  const clientId = String(h.clientId ?? '').trim();
  const secret = String(h.secret ?? '');
  const timestamp = h.autoTimestamp === false ? String(h.timestamp ?? '').trim() : now.toISOString();
  if (!clientId) throw new ProxyError('HMAC_INVALID', 'HMAC needs a Client ID.');
  if (!secret) throw new ProxyError('HMAC_INVALID', 'HMAC needs a Client Secret.');
  if (!timestamp) throw new ProxyError('HMAC_INVALID', 'HMAC timestamp is empty. Turn on "Auto" or type a timestamp.');
  if (/[\r\n]/.test(clientId + timestamp)) throw new ProxyError('HMAC_INVALID', 'HMAC Client ID and timestamp cannot contain line breaks.');
  const bodyText = body ? body.toString('utf8').replace(/\r\n/g, '\n') : '';
  const canonical = `${method}\n${url.pathname}${url.search}\n${timestamp}\n${bodyText}`;
  const signature = createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
  for (const k of Object.keys(headers)) if (['x-client-id', 'x-timestamp', 'x-signature'].includes(k.toLowerCase())) delete headers[k];
  headers['x-client-id'] = clientId;
  headers['x-timestamp'] = timestamp;
  headers['x-signature'] = signature;
  return { canonical, timestamp, signature };
}
const has = (h: Record<string, unknown>, name: string) => Object.keys(h).some((k) => k.toLowerCase() === name);

/** Build the final method/url/headers/body from the request spec (auth + body encoding applied). */
export function prepare(req: ProxyRequest): Prepared {
  // Validation, auth and body rules live in shared/outgoing.ts (also used by the cURL builder).
  const outgoing = buildOutgoing(req);
  const method = outgoing.method;
  const url = new URL(outgoing.url);

  const headers: Record<string, string | string[]> = {};
  for (const h of outgoing.headers) {
    const existing = Object.keys(headers).find((k) => k.toLowerCase() === h.key.toLowerCase());
    if (existing) headers[existing] = ([] as string[]).concat(headers[existing], h.value);
    else headers[h.key] = h.value;
  }

  let body: Buffer | undefined;
  const b = outgoing.body;
  if (b.mode === 'raw' || b.mode === 'urlencoded') {
    let text = b.text;
    if (req.hmac?.enabled && req.hmac.minifyJson !== false && b.mode === 'raw' && req.body?.rawType === 'json' && text.trim()) {
      try {
        text = JSON.stringify(JSON.parse(text));
      } catch {
        /* not valid JSON (e.g. an unresolved variable): sign and send it as typed */
      }
    }
    body = Buffer.from(text, 'utf8');
  } else if (b.mode === 'formdata') {
    const boundary = '----molebila' + randomBytes(12).toString('hex');
    const esc = (s: string) => s.replace(/["\r\n]/g, '_');
    const parts: Buffer[] = [];
    for (const x of b.fields) {
      if (x.file) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(x.key)}"; filename="${esc(x.file.name)}"\r\nContent-Type: ${x.file.mime.replace(/[\r\n]/g, '')}\r\n\r\n`), Buffer.from(x.file.data, 'base64'), Buffer.from('\r\n'));
      } else {
        const ct = x.contentType ? `Content-Type: ${x.contentType}\r\n` : '';
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(x.key)}"\r\n${ct}\r\n${x.value}\r\n`));
      }
    }
    body = Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
    if (!has(headers, 'content-type')) headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
  }

  const hmacSignature = req.hmac?.enabled ? signHmac(req.hmac, method, url, body, headers).signature : undefined;
  if (!has(headers, 'user-agent')) headers['User-Agent'] = 'molebila/1.0';
  if (!has(headers, 'accept')) headers['Accept'] = '*/*';
  if (!has(headers, 'accept-encoding')) headers['Accept-Encoding'] = 'gzip, deflate, br';
  if (body && !has(headers, 'content-length')) headers['Content-Length'] = String(body.length);
  else if (!body && ['POST', 'PUT', 'PATCH'].includes(method) && !has(headers, 'content-length')) headers['Content-Length'] = '0';
  return { method, url, headers, body, outgoing, hmacSignature };
}

export interface RawResult {
  status: number;
  statusText: string;
  headers: { key: string; value: string }[];
  body: Buffer;
  timeMs: number;
}

export function execute(
  p: { method: string; url: URL; headers: Record<string, string | string[]>; body?: Buffer },
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = DEFAULT_MAX_BYTES,
): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const lib = p.url.protocol === 'https:' ? https : http;
    const req = lib.request(
      p.url,
      { method: p.method, headers: p.headers, agent: false, ...(p.url.protocol === 'https:' ? { rejectUnauthorized: false } : {}) },
      (res) => {
        let stream: Readable = res;
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        if (p.method !== 'HEAD') {
          if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
          else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
          else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
        }
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on('data', (c: Buffer) => {
          total += c.length;
          if (total > maxBytes) {
            finish(() => reject(new ProxyError('RESPONSE_TOO_LARGE', `Response exceeded the maximum size of ${maxBytes} bytes.`)));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        stream.on('end', () =>
          finish(() => {
            const headers: { key: string; value: string }[] = [];
            for (let i = 0; i < res.rawHeaders.length; i += 2) headers.push({ key: res.rawHeaders[i], value: res.rawHeaders[i + 1] });
            resolve({
              status: res.statusCode ?? 0,
              statusText: res.statusMessage ?? '',
              headers,
              body: Buffer.concat(chunks),
              timeMs: Number(process.hrtime.bigint() - started) / 1e6,
            });
          }),
        );
        stream.on('error', (e) => finish(() => reject(mapError(e))));
        res.on('error', (e) => finish(() => reject(mapError(e))));
      },
    );
    const timer = setTimeout(() => {
      finish(() => reject(new ProxyError('TIMEOUT', `Request timed out after ${timeoutMs} ms.`)));
      req.destroy();
    }, timeoutMs);
    req.on('error', (e) => finish(() => reject(mapError(e))));
    if (p.body) req.write(p.body);
    req.end();
  });
}

function mapError(e: unknown): ProxyError {
  if (e instanceof ProxyError) return e;
  const err = e as NodeJS.ErrnoException;
  const code = err.code ?? '';
  const host = (err as any).hostname || (err as any).address || '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new ProxyError('DNS_FAILURE', `DNS lookup failed${host ? ` for "${host}"` : ''}. Check the host name.`);
  if (code === 'ECONNREFUSED') return new ProxyError('CONNECTION_REFUSED', `Connection refused${(err as any).port ? ` on port ${(err as any).port}` : ''}. Is the server running?`);
  if (code === 'ECONNRESET') return new ProxyError('CONNECTION_RESET', 'The connection was reset by the server.');
  if (code === 'ETIMEDOUT') return new ProxyError('TIMEOUT', 'Connection timed out.');
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return new ProxyError('HOST_UNREACHABLE', 'Host or network unreachable.');
  if (/^ERR_TLS|CERT|SSL/i.test(code) || /ssl|tls|certificate/i.test(err.message)) return new ProxyError('TLS_ERROR', `TLS error: ${err.message}`);
  if (code.startsWith('Z_') || code === 'ERR_BROTLI_DECOMPRESSION_FAILED') return new ProxyError('DECODE_ERROR', `Could not decode the response body: ${err.message}`);
  return new ProxyError('NETWORK_ERROR', err.message || 'Network error.');
}

export function clampTimeout(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(n, MAX_TIMEOUT_MS);
}
export function clampMax(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_BYTES;
  return Math.min(n, DEFAULT_MAX_BYTES * 10);
}

export function decodeBody(buf: Buffer): { text: string; isBinary: boolean } {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), isBinary: false };
  } catch {
    return { text: '', isBinary: true };
  }
}

/** Loads the variable scopes (environment, collection, globals) referenced by a request payload. */
export type ScopeLoader = (body: { environmentId?: unknown; collectionId?: unknown }) => Promise<Scopes & { environmentName?: string }>;

export interface ResolvedPayload<T> {
  request: T;
  resolution: Resolution;
  environmentName?: string;
  /** What the request log must never store in plain text. */
  redact: RedactContext;
}

/** Apply the shared resolver to the raw request (stored drafts keep their {{...}} text). */
export async function resolvePayload<T extends ProxyRequest>(body: T, loadScopes?: ScopeLoader): Promise<ResolvedPayload<T>> {
  const scopes = loadScopes ? await loadScopes(body as { environmentId?: unknown; collectionId?: unknown }) : {};
  const map = buildVarMap(scopes);
  const { request, ...resolution } = resolveRequest(body, map);
  const a = request.auth;
  const redact: RedactContext = {
    // Basic: the password and the encoded credential (echo servers reflect the Authorization header).
    secrets: [...secretValues(map), ...(a?.type === 'basic' && a.password ? [a.password, base64Utf8(`${a.username ?? ''}:${a.password}`)] : [])],
    headers: a?.type === 'apikey' && a.in !== 'query' && a.key ? [a.key.toLowerCase()] : [],
    query: a?.type === 'apikey' && a.in === 'query' && a.key ? [a.key.toLowerCase()] : [],
  };
  if (a?.type === 'apikey' && a.value) redact.secrets.push(a.value);
  if (a?.type === 'bearer' && a.token) redact.secrets.push(a.token);
  if (request.hmac?.enabled && request.hmac.secret) redact.secrets.push(request.hmac.secret);
  return { request, resolution, environmentName: scopes.environmentName, redact };
}

const VAR_ONLY = /^\{\{[^{}]+\}\}$/;

/** Raw request kept in the log for "Open in new tab": {{variables}} yes, literal credentials no. */
export function logDraft(raw: ProxyRequest): Record<string, unknown> {
  const a = raw.auth ?? {};
  const keep = (v?: string) => (v && VAR_ONLY.test(v.trim()) ? v : '');
  const kv = (rows?: KV[]) => (rows ?? []).filter((r) => r && r.key).map((r) => ({ key: String(r.key), value: String(r.value ?? ''), enabled: r.enabled !== false }));
  return {
    method: String(raw.method ?? 'GET').toUpperCase(),
    url: String(raw.url ?? ''),
    headers: kv(raw.headers),
    auth: { type: a.type ?? 'none', in: a.in, key: a.key ?? '', token: keep(a.token), username: a.username ?? '', password: keep(a.password), value: keep(a.value) },
    body: { mode: raw.body?.mode ?? 'none', rawType: raw.body?.rawType, raw: raw.body?.raw ?? '', urlencoded: kv(raw.body?.urlencoded), formdata: kv(raw.body?.formdata) },
    ...(raw.hmac?.enabled
      ? { hmac: { enabled: true, clientId: String(raw.hmac.clientId ?? ''), secret: keep(raw.hmac.secret), autoTimestamp: raw.hmac.autoTimestamp !== false, timestamp: String(raw.hmac.timestamp ?? ''), minifyJson: raw.hmac.minifyJson !== false } }
      : {}),
  };
}

interface LogCtx {
  raw: ProxyRequest & { meta?: LogInput['meta'] };
  resolved?: ResolvedPayload<ProxyRequest>;
}

/** Build a log record for one HTTP exchange (redaction happens in the logger). */
export function logInput(
  source: LogInput['source'],
  ctx: LogCtx,
  p: { method?: string; url?: string; headers?: Record<string, string | string[]>; body?: Buffer; result?: RawResult; error?: { code: string; message: string }; durationMs: number },
): LogInput {
  const req = ctx.resolved?.request ?? ctx.raw;
  return {
    source,
    meta: ctx.raw.meta,
    environmentName: ctx.resolved?.environmentName,
    method: p.method ?? String(req.method ?? 'GET').toUpperCase(),
    rawUrl: String(ctx.raw.url ?? ''),
    resolvedUrl: p.url ?? String(req.url ?? ''),
    authType: source === 'cors-preflight' ? 'none' : String(ctx.raw.auth?.type ?? 'none'),
    requestHeaders: headerList(p.headers ?? {}),
    requestBody: p.body,
    response: p.result ? { status: p.result.status, statusText: p.result.statusText, headers: p.result.headers, body: p.result.body } : undefined,
    error: p.error,
    durationMs: p.durationMs,
    draft: logDraft(ctx.raw),
    redact: ctx.resolved?.redact ?? { secrets: [] },
  };
}

export function proxyRouter(loadScopes?: ScopeLoader, logger?: RequestLogger): Router {
  const r = Router();
  r.post('/', async (req, res) => {
    let resolution: Resolution | undefined;
    const raw = (req.body ?? {}) as LogCtx['raw'];
    const ctx: LogCtx = { raw };
    let prepared: Prepared | undefined;
    const started = performance.now();
    try {
      const resolved = await resolvePayload(raw as ProxyRequest, loadScopes);
      ctx.resolved = resolved;
      resolution = resolved.resolution;
      const body = resolved.request;
      prepared = prepare(body);
      const out = await execute(prepared, clampTimeout(body.timeoutMs), clampMax(body.maxBytes));
      const { text, isBinary } = decodeBody(out.body);
      await logger?.(logInput('send', ctx, { method: prepared.method, url: prepared.url.toString(), headers: prepared.headers, body: prepared.body, result: out, durationMs: out.timeMs }));
      res.json({
        ok: true,
        status: out.status,
        statusText: out.statusText,
        headers: out.headers,
        body: text,
        isBinary,
        ...(isBinary ? { bodyBase64: out.body.toString('base64') } : {}),
        size: out.body.length,
        timeMs: Math.round(out.timeMs * 100) / 100,
        requestUrl: prepared.url.toString(),
        resolution,
      });
    } catch (e) {
      const pe = e instanceof ProxyError ? e : new ProxyError('INTERNAL', (e as Error).message);
      await logger?.(
        logInput('send', ctx, {
          method: prepared?.method,
          url: prepared?.url.toString(),
          headers: prepared?.headers,
          body: prepared?.body,
          error: { code: pe.code, message: pe.message },
          durationMs: performance.now() - started,
        }),
      );
      res.json({ ok: false, error: { code: pe.code, message: pe.message }, resolution });
    }
  });
  return r;
}
