import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Local stand-in for Jira Cloud (read endpoints only). Listens on 127.0.0.1 and records every request. */
export interface MockIssue {
  key: string;
  summary: string;
  status: { id: string; name: string; category: 'new' | 'indeterminate' | 'done' };
  project?: { key: string; name: string };
  priority?: string;
  assignee?: { accountId: string; displayName: string } | null;
  duedate?: string | null;
  /** ISO times as Jira sends them (any offset). */
  created?: string;
  updated?: string;
  labels?: string[];
  description?: unknown;
  subtasks?: { key: string; summary: string; status: { name: string; category: 'new' | 'indeterminate' | 'done' } }[];
}

export interface MockJiraState {
  email: string;
  token: string;
  issues: MockIssue[];
  /** Per project: statuses in workflow order. */
  projectStatuses: Record<string, { id: string; name: string; category: 'new' | 'indeterminate' | 'done' }[]>;
  comments: Record<string, { id: string; author: string; created: string; text: string }[]>;
  pageSize: number;
  /** Next N search calls answer with this status code. */
  failSearch?: { status: number; times: number; body?: unknown; retryAfter?: number };
  requests: { method: string; path: string; query: string; auth: string | undefined }[];
}

export const adfDoc = (...paras: string[]) => ({
  type: 'doc',
  version: 1,
  content: paras.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })),
});

export function issueJson(i: MockIssue) {
  const project = i.project ?? { key: i.key.split('-')[0], name: `Project ${i.key.split('-')[0]}` };
  return {
    id: String(10000 + Number(i.key.split('-')[1])),
    key: i.key,
    fields: {
      summary: i.summary,
      description: i.description ?? null,
      status: { id: i.status.id, name: i.status.name, statusCategory: { key: i.status.category } },
      priority: i.priority ? { name: i.priority } : null,
      assignee: i.assignee ? { ...i.assignee, avatarUrls: { '48x48': 'http://127.0.0.1/avatar.png' } } : null,
      duedate: i.duedate ?? null,
      ...(i.created ? { created: i.created } : {}),
      ...(i.updated ? { updated: i.updated } : {}),
      labels: i.labels ?? [],
      project,
      subtasks: (i.subtasks ?? []).map((s) => ({ key: s.key, fields: { summary: s.summary, status: { name: s.status.name, statusCategory: { key: s.status.category } } } })),
    },
  };
}

export const newMockState = (over: Partial<MockJiraState> = {}): MockJiraState => ({
  email: 'tester@example.com',
  token: 'mock-token-value-123',
  issues: [],
  projectStatuses: {},
  comments: {},
  pageSize: 100,
  requests: [],
  ...over,
});

export async function startMockJira(state: MockJiraState): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    state.requests.push({ method: req.method ?? '', path: u.pathname, query: u.search, auth: req.headers.authorization });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return send(405, { errorMessages: ['read-only mock'] });
    const expected = `Basic ${Buffer.from(`${state.email}:${state.token}`).toString('base64')}`;
    if (req.headers.authorization !== expected) return send(401, { errorMessages: ['bad credentials'] });
    if (u.pathname === '/rest/api/3/myself') return send(200, { displayName: 'Budi Tester', accountId: 'acc-me' });
    if (u.pathname === '/rest/api/3/search/jql') {
      if (state.failSearch && state.failSearch.times > 0) {
        state.failSearch.times--;
        return send(state.failSearch.status, state.failSearch.body ?? {}, state.failSearch.retryAfter ? { 'Retry-After': String(state.failSearch.retryAfter) } : {});
      }
      const start = Number(u.searchParams.get('nextPageToken') ?? 0) || 0;
      const size = Math.min(Number(u.searchParams.get('maxResults') ?? 100), state.pageSize);
      const slice = state.issues.slice(start, start + size);
      const next = start + size;
      return send(200, { issues: slice.map(issueJson), ...(next < state.issues.length ? { nextPageToken: String(next) } : { isLast: true }) });
    }
    const st = /^\/rest\/api\/3\/project\/([A-Z0-9_]+)\/statuses$/.exec(u.pathname);
    if (st) {
      const list = state.projectStatuses[st[1]];
      if (!list) return send(404, { errorMessages: ['No project could be found'] });
      return send(200, [{ id: '1', name: 'Task', subtask: false, statuses: list.map((s) => ({ id: s.id, name: s.name, statusCategory: { key: s.category } })) }]);
    }
    const cm = /^\/rest\/api\/3\/issue\/([A-Z][A-Z0-9_]+-\d+)\/comment$/.exec(u.pathname);
    if (cm) {
      const list = state.comments[cm[1]] ?? [];
      return send(200, { total: list.length, comments: list.map((c) => ({ id: c.id, author: { displayName: c.author }, created: c.created, body: adfDoc(c.text) })) });
    }
    return send(404, { errorMessages: ['not found'] });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}
