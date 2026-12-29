import { checkBaseUrl, sameOrigin, type IntegrationKind } from '../../shared/taskNet.js';

export type NetErrorCode = 'blocked' | 'network' | 'timeout' | 'too-large' | 'redirect' | 'bad-json';

/** Failure of an outbound call. The message is fixed text: it never carries headers or URLs with secrets. */
export class NetError extends Error {
  constructor(public code: NetErrorCode, message: string) {
    super(message);
  }
}

export interface HttpResult {
  status: number;
  retryAfterSec?: number;
  json: unknown;
}

export interface SafeGetOptions {
  kind: IntegrationKind;
  /** The configured base URL. Requests must stay on its origin. */
  baseUrl: string;
  headers: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new NetError('too-large', 'Respons terlalu besar.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * GET a JSON document. This is the only outbound call in the Task integrations (read-only by construction):
 * the host is checked against the allow-list, redirects stay on the same origin, time and size are capped.
 */
export async function safeGetJson(url: string, o: SafeGetOptions): Promise<HttpResult> {
  const base = checkBaseUrl(o.kind, o.baseUrl);
  if (!base.ok) throw new NetError('blocked', 'Alamat tujuan tidak diizinkan.');
  const doFetch = o.fetchImpl ?? fetch;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!sameOrigin(current, o.baseUrl)) throw new NetError('blocked', 'Alamat tujuan tidak diizinkan.');
    let res: Response;
    try {
      res = await doFetch(current, {
        method: 'GET',
        headers: { Accept: 'application/json', ...o.headers },
        redirect: 'manual',
        signal: AbortSignal.timeout(o.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new NetError('timeout', 'Server tidak merespons tepat waktu.');
      throw new NetError('network', 'Tidak dapat terhubung ke server.');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get('location');
      if (!loc) throw new NetError('redirect', 'Pengalihan tidak valid.');
      try {
        current = new URL(loc, current).toString();
      } catch {
        throw new NetError('redirect', 'Pengalihan tidak valid.');
      }
      continue;
    }
    let text: string;
    try {
      text = await readCapped(res, o.maxBytes ?? DEFAULT_MAX_BYTES);
    } catch (e) {
      if (e instanceof NetError) throw e;
      const name = (e as { name?: string })?.name;
      throw new NetError(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', 'Gagal membaca respons.');
    }
    let json: unknown = null;
    if (text.trim()) {
      try {
        json = JSON.parse(text);
      } catch {
        if (res.ok) throw new NetError('bad-json', 'Respons server bukan JSON.');
      }
    }
    const ra = Number(res.headers.get('retry-after'));
    return { status: res.status, json, ...(Number.isFinite(ra) && ra > 0 ? { retryAfterSec: ra } : {}) };
  }
  throw new NetError('redirect', 'Terlalu banyak pengalihan.');
}
