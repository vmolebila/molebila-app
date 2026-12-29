import { JIRA_KEY_RE } from '../../../shared/taskNet.js';
import { NetError, safeGetJson, type HttpResult } from '../net.js';

export type JiraErrorKind = 'auth' | 'not-found' | 'bad-request' | 'rate-limit' | 'server' | 'network' | 'timeout' | 'config';

/** A readable failure. Messages are fixed text (plus Jira's own error line for a bad JQL), never headers or tokens. */
export class JiraError extends Error {
  constructor(public kind: JiraErrorKind, message: string) {
    super(message);
  }
}

export interface JiraClientOptions {
  baseUrl: string;
  email: string;
  fetchImpl?: typeof fetch;
  /** Test hook: replaces the real wait before a 429 retry. */
  sleep?: (ms: number) => Promise<void>;
}

const SEARCH_FIELDS = 'summary,description,status,priority,assignee,duedate,labels,subtasks,project,issuetype,created,updated';
export const MAX_ISSUES = 2000;
const PAGE = 100;
const MAX_RETRY_WAIT_SEC = 30;

const cleanLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) : '');

/**
 * Read-only Jira Cloud client. The only HTTP verb in this module is GET (see `safeGetJson`),
 * so no write request can be sent to Jira.
 */
export class JiraClient {
  private auth: string;
  constructor(private o: JiraClientOptions, token: string) {
    this.auth = `Basic ${Buffer.from(`${o.email}:${token}`).toString('base64')}`;
  }

  private async raw(path: string): Promise<HttpResult> {
    const url = `${this.o.baseUrl}${path}`;
    try {
      return await safeGetJson(url, { kind: 'jira', baseUrl: this.o.baseUrl, headers: { Authorization: this.auth }, fetchImpl: this.o.fetchImpl });
    } catch (e) {
      if (e instanceof NetError) {
        throw new JiraError(e.code === 'timeout' ? 'timeout' : e.code === 'blocked' ? 'config' : 'network', e.code === 'network' ? 'Tidak dapat terhubung ke Jira.' : e.message);
      }
      throw e;
    }
  }

  private async get(path: string): Promise<any> {
    let res = await this.raw(path);
    if (res.status === 429) {
      const wait = Math.min(res.retryAfterSec ?? 2, MAX_RETRY_WAIT_SEC);
      await (this.o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(wait * 1000);
      res = await this.raw(path);
    }
    if (res.status >= 200 && res.status < 300) return res.json;
    if (res.status === 401 || res.status === 403) throw new JiraError('auth', 'Autentikasi Jira gagal. Periksa email dan token.');
    if (res.status === 404) throw new JiraError('not-found', 'Data tidak ditemukan di Jira. Periksa URL dan izin akses.');
    if (res.status === 429) throw new JiraError('rate-limit', 'Jira membatasi permintaan (429). Coba lagi nanti.');
    if (res.status === 400) {
      const msg = cleanLine((res.json as { errorMessages?: unknown[] } | null)?.errorMessages?.[0]);
      throw new JiraError('bad-request', msg ? `Jira menolak permintaan: ${msg}` : 'Jira menolak permintaan. Periksa JQL.');
    }
    throw new JiraError('server', `Jira mengembalikan kesalahan (${res.status}).`);
  }

  async myself(): Promise<{ displayName: string; accountId: string }> {
    const j = await this.get('/rest/api/3/myself');
    return { displayName: cleanLine(j?.displayName) || 'Pengguna Jira', accountId: cleanLine(j?.accountId) };
  }

  /** Paged search (`nextPageToken`). Stops at 2,000 issues and reports `capped` when more exist. */
  async searchIssues(jql: string): Promise<{ issues: unknown[]; capped: boolean }> {
    const issues: unknown[] = [];
    let token: string | undefined;
    for (let page = 0; page < MAX_ISSUES / PAGE + 2; page++) {
      const q = `jql=${encodeURIComponent(jql)}&fields=${SEARCH_FIELDS}&maxResults=${PAGE}${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`;
      const j = await this.get(`/rest/api/3/search/jql?${q}`);
      if (!j || !Array.isArray(j.issues)) throw new JiraError('server', 'Respons pencarian Jira tidak dikenali.');
      issues.push(...j.issues);
      token = typeof j.nextPageToken === 'string' && j.nextPageToken && j.isLast !== true ? j.nextPageToken : undefined;
      if (!token) return { issues: issues.slice(0, MAX_ISSUES), capped: issues.length > MAX_ISSUES };
      if (issues.length >= MAX_ISSUES) return { issues: issues.slice(0, MAX_ISSUES), capped: true };
    }
    return { issues: issues.slice(0, MAX_ISSUES), capped: true };
  }

  projectStatuses(projectKey: string): Promise<unknown> {
    if (!/^[A-Z][A-Z0-9_]+$/.test(projectKey)) throw new JiraError('config', 'Key project tidak valid.');
    return this.get(`/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`);
  }

  comments(issueKey: string): Promise<unknown> {
    if (!JIRA_KEY_RE.test(issueKey)) throw new JiraError('config', 'Key issue tidak valid.');
    return this.get(`/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?maxResults=100&orderBy=created`);
  }
}
