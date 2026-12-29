import { HttpError } from '../fsutil.js';
import type { ClusterConfig } from '../../shared/inspector.js';

const TIMEOUT_MS = 20_000;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Reads only what OpenSearch says about an error, never our own headers. */
function reason(body: any, status: number): string {
  const r = body?.error?.root_cause?.[0]?.reason ?? body?.error?.reason ?? (typeof body?.error === 'string' ? body.error : '');
  return String(r || `OpenSearch answered ${status}.`).slice(0, 400);
}

/** Minimal read-only OpenSearch client (search and mapping only). */
export class OpenSearch {
  constructor(
    private cluster: ClusterConfig,
    private password: string,
    private fetchImpl: FetchLike = (u, i) => fetch(u, i),
  ) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.cluster.username) {
      headers.Authorization = `Basic ${Buffer.from(`${this.cluster.username}:${this.password}`).toString('base64')}`;
    }
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.cluster.url}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new HttpError(504, `Cluster "${this.cluster.name}" did not answer within ${TIMEOUT_MS / 1000}s.`);
      throw new HttpError(502, `Cannot reach cluster "${this.cluster.name}".`);
    }
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new HttpError(502, 'OpenSearch response is too large.');
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 || res.status === 403) throw new HttpError(502, `Cluster "${this.cluster.name}" rejected the credentials (${res.status}).`);
    if (!res.ok) throw new HttpError(502, reason(data, res.status));
    return data;
  }

  search(body: unknown): Promise<any> {
    return this.call('POST', `/${encodeURIComponent(this.cluster.index).replace(/%2A/gi, '*').replace(/%2C/gi, ',')}/_search?ignore_unavailable=true&allow_no_indices=true`, body);
  }

  mapping(): Promise<any> {
    return this.call('GET', `/${encodeURIComponent(this.cluster.index).replace(/%2A/gi, '*').replace(/%2C/gi, ',')}/_mapping`);
  }
}
