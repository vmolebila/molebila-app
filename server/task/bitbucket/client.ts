import { SLUG_SEGMENT_RE, sameOrigin } from '../../../shared/taskNet.js';
import { NetError, safeGetJson, type HttpResult } from '../net.js';

export type BitbucketErrorKind = 'auth' | 'not-found' | 'bad-request' | 'rate-limit' | 'server' | 'network' | 'timeout' | 'config';

/** Readable failure. Messages are fixed text, never headers or tokens. */
export class BitbucketError extends Error {
  constructor(public kind: BitbucketErrorKind, message: string) {
    super(message);
  }
}

export interface BitbucketClientOptions {
  /** e.g. `https://api.bitbucket.org/2.0` (no trailing slash). */
  baseUrl: string;
  email: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export const PAGELEN = 50;
export const MAX_PAGES = 5;
const MAX_RETRY_WAIT_SEC = 30;

type Obj = Record<string, any>;

/**
 * Read-only Bitbucket Cloud client (API token, Basic auth with the Atlassian email).
 * Like the Jira client, it can only send GET (see `safeGetJson`).
 */
export class BitbucketClient {
  private auth: string;
  constructor(private o: BitbucketClientOptions, token: string) {
    this.auth = `Basic ${Buffer.from(`${o.email}:${token}`).toString('base64')}`;
  }

  private async raw(url: string): Promise<HttpResult> {
    try {
      return await safeGetJson(url, { kind: 'bitbucket', baseUrl: this.o.baseUrl, headers: { Authorization: this.auth }, fetchImpl: this.o.fetchImpl });
    } catch (e) {
      if (e instanceof NetError) {
        throw new BitbucketError(e.code === 'timeout' ? 'timeout' : e.code === 'blocked' ? 'config' : 'network', e.code === 'network' ? 'Tidak dapat terhubung ke Bitbucket.' : e.message);
      }
      throw e;
    }
  }

  private async get(url: string): Promise<any> {
    let res = await this.raw(url);
    if (res.status === 429) {
      const wait = Math.min(res.retryAfterSec ?? 2, MAX_RETRY_WAIT_SEC);
      await (this.o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(wait * 1000);
      res = await this.raw(url);
    }
    if (res.status >= 200 && res.status < 300) return res.json;
    if (res.status === 401 || res.status === 403) throw new BitbucketError('auth', 'Autentikasi Bitbucket gagal. Periksa email, token, dan scope (read:user, read:repository, read:pullrequest).');
    if (res.status === 404) throw new BitbucketError('not-found', 'Workspace atau repository tidak ditemukan di Bitbucket.');
    if (res.status === 429) throw new BitbucketError('rate-limit', 'Bitbucket membatasi permintaan (429). Coba lagi nanti.');
    if (res.status === 400) throw new BitbucketError('bad-request', 'Bitbucket menolak permintaan.');
    throw new BitbucketError('server', `Bitbucket mengembalikan kesalahan (${res.status}).`);
  }

  private seg(v: string, what: string): string {
    if (!SLUG_SEGMENT_RE.test(v)) throw new BitbucketError('config', `${what} tidak valid.`);
    return encodeURIComponent(v);
  }

  /** Reads pages until `stop(item)` says so, there is no `next`, or `maxPages` pages were read. */
  private async pages(firstUrl: string, stop?: (item: Obj) => boolean, maxPages = MAX_PAGES): Promise<Obj[]> {
    const out: Obj[] = [];
    let url: string | undefined = firstUrl;
    for (let page = 0; url && page < maxPages; page++) {
      const j = await this.get(url);
      if (!j || !Array.isArray(j.values)) throw new BitbucketError('server', 'Respons Bitbucket tidak dikenali.');
      for (const item of j.values) {
        if (stop?.(item)) return out;
        out.push(item);
      }
      const next: unknown = j.next;
      // `next` is a full URL from the server: follow it only on the same origin.
      url = typeof next === 'string' && sameOrigin(next, this.o.baseUrl) ? next : undefined;
    }
    return out;
  }

  async user(): Promise<{ displayName: string }> {
    const j = await this.get(`${this.o.baseUrl}/user`);
    const name = typeof j?.display_name === 'string' ? j.display_name.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : '';
    return { displayName: name || 'Pengguna Bitbucket' };
  }

  async repositories(workspace: string): Promise<{ slug: string; name: string }[]> {
    const items = await this.pages(`${this.o.baseUrl}/repositories/${this.seg(workspace, 'Workspace')}?pagelen=100&sort=-updated_on`, undefined, 5);
    return items.flatMap((r) => (typeof r?.slug === 'string' && SLUG_SEGMENT_RE.test(r.slug) ? [{ slug: r.slug as string, name: String(r.name ?? r.slug).slice(0, 120) }] : []));
  }

  /** Newest pull requests first. `stop` ends reading at the first item that is old enough. */
  async pullRequests(workspace: string, repo: string, stop?: (pr: Obj) => boolean): Promise<Obj[]> {
    const q = 'state=OPEN&state=MERGED&state=DECLINED&sort=-updated_on';
    return this.pages(`${this.o.baseUrl}/repositories/${this.seg(workspace, 'Workspace')}/${this.seg(repo, 'Repository')}/pullrequests?${q}&pagelen=${PAGELEN}`, stop);
  }

  async branches(workspace: string, repo: string, stop?: (b: Obj) => boolean): Promise<Obj[]> {
    return this.pages(`${this.o.baseUrl}/repositories/${this.seg(workspace, 'Workspace')}/${this.seg(repo, 'Repository')}/refs/branches?sort=-target.date&pagelen=${PAGELEN}`, stop);
  }

  async prCommits(workspace: string, repo: string, id: number): Promise<Obj[]> {
    if (!Number.isInteger(id) || id <= 0) throw new BitbucketError('config', 'ID pull request tidak valid.');
    const j = await this.get(`${this.o.baseUrl}/repositories/${this.seg(workspace, 'Workspace')}/${this.seg(repo, 'Repository')}/pullrequests/${id}/commits?pagelen=20`);
    return Array.isArray(j?.values) ? j.values.slice(0, 20) : [];
  }
}
