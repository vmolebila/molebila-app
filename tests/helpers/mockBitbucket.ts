import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Local stand-in for Bitbucket Cloud (read endpoints, `/2.0` prefix). Listens on 127.0.0.1 and records every request. */
export interface MockPr {
  id: number;
  title: string;
  state?: 'OPEN' | 'MERGED' | 'DECLINED';
  source: string;
  destination?: string;
  updated: string;
  author?: string;
  reviewers?: { name: string; approved: boolean }[];
}
export interface MockBranch {
  name: string;
  date: string;
}
export interface MockRepo {
  prs: MockPr[];
  branches: MockBranch[];
  commits: Record<number, { hash: string; message: string; author: string; date: string }[]>;
}
export interface MockBbState {
  email: string;
  token: string;
  workspace: string;
  repos: Record<string, MockRepo>;
  pageSize: number;
  failWith?: { status: number; times: number; retryAfter?: number };
  requests: { method: string; path: string; query: string; auth: string | undefined }[];
}

export const newBbState = (over: Partial<MockBbState> = {}): MockBbState => ({
  email: 'tester@example.com',
  token: 'bb-token-value-456',
  workspace: 'acme',
  repos: {},
  pageSize: 50,
  requests: [],
  ...over,
});
export const emptyRepo = (over: Partial<MockRepo> = {}): MockRepo => ({ prs: [], branches: [], commits: {}, ...over });

export async function startMockBitbucket(state: MockBbState): Promise<{ url: string; close: () => Promise<void> }> {
  let origin = '';
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    state.requests.push({ method: req.method ?? '', path: u.pathname, query: u.search, auth: req.headers.authorization });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { error: { message: 'read-only mock' } });
    const expected = `Basic ${Buffer.from(`${state.email}:${state.token}`).toString('base64')}`;
    if (req.headers.authorization !== expected) return send(401, { error: { message: 'bad credentials' } });
    if (state.failWith && state.failWith.times > 0 && u.pathname.includes('/pullrequests') && !u.pathname.endsWith('/commits')) {
      state.failWith.times--;
      return send(state.failWith.status, {}, state.failWith.retryAfter ? { 'Retry-After': String(state.failWith.retryAfter) } : {});
    }
    const page = <T,>(all: T[]) => {
      const n = Number(u.searchParams.get('page') ?? 1) || 1;
      const size = Math.min(Number(u.searchParams.get('pagelen') ?? 50), state.pageSize);
      const values = all.slice((n - 1) * size, n * size);
      const q = new URLSearchParams(u.searchParams);
      q.set('page', String(n + 1));
      return { pagelen: size, page: n, values, ...(n * size < all.length ? { next: `${origin}${u.pathname}?${q.toString()}` } : {}) };
    };
    if (u.pathname === '/2.0/user') return send(200, { display_name: 'Budi BB', uuid: '{u1}' });
    const repos = /^\/2\.0\/repositories\/([^/]+)$/.exec(u.pathname);
    if (repos) {
      if (repos[1] !== state.workspace) return send(404, { error: { message: 'No workspace' } });
      return send(200, page(Object.keys(state.repos).map((slug) => ({ slug, name: `Repo ${slug}` }))));
    }
    const m = /^\/2\.0\/repositories\/([^/]+)\/([^/]+)\/(pullrequests|refs\/branches)(?:\/(\d+)\/commits)?$/.exec(u.pathname);
    if (!m) return send(404, { error: { message: 'not found' } });
    const repo = m[1] === state.workspace ? state.repos[m[2]] : undefined;
    if (!repo) return send(404, { error: { message: 'No repository' } });
    if (m[3] === 'pullrequests' && m[4]) return send(200, { values: (repo.commits[Number(m[4])] ?? []).map((c) => ({ hash: c.hash, message: c.message, date: c.date, author: { raw: `${c.author} <${c.author.toLowerCase()}@example.com>`, user: { display_name: c.author } } })) });
    if (m[3] === 'pullrequests') {
      const states = u.searchParams.getAll('state');
      const list = repo.prs
        .filter((p) => !states.length || states.includes(p.state ?? 'OPEN'))
        .sort((a, b) => b.updated.localeCompare(a.updated))
        .map((p) => ({
          id: p.id, title: p.title, state: p.state ?? 'OPEN', updated_on: p.updated,
          author: { display_name: p.author ?? 'Penulis' },
          source: { branch: { name: p.source } }, destination: { branch: { name: p.destination ?? 'main' } },
          links: { html: { href: `https://bitbucket.org/${state.workspace}/${m[2]}/pull-requests/${p.id}` } },
          participants: (p.reviewers ?? []).map((r) => ({ role: 'REVIEWER', approved: r.approved, user: { display_name: r.name } })),
        }));
      return send(200, page(list));
    }
    const list = [...repo.branches].sort((a, b) => b.date.localeCompare(a.date)).map((b) => ({ name: b.name, target: { date: b.date }, links: { html: { href: `https://bitbucket.org/${state.workspace}/${m[2]}/branch/${b.name}` } } }));
    return send(200, page(list));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: `${origin}/2.0`, close: () => new Promise<void>((r) => server.close(() => r())) };
}
