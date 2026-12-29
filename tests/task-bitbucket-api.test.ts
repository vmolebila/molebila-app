import { readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { BitbucketSync } from '../server/task/bitbucket/sync.js';
import { JiraSync } from '../server/task/jira/sync.js';
import { TaskStore } from '../server/task/store.js';
import { newMockState, startMockJira, type MockJiraState } from './helpers/mockJira.js';
import { emptyRepo, newBbState, startMockBitbucket, type MockBbState } from './helpers/mockBitbucket.js';

let root: string;
let jira: MockJiraState;
let bb: MockBbState;
let jiraUrl: string;
let bbUrl: string;
let stops: (() => Promise<void>)[] = [];

const nowIso = () => new Date().toISOString();
const issue = (n: number) => ({ key: `PRJ-${n}`, summary: `Issue ${n}`, status: { id: '1', name: 'To Do', category: 'new' as const }, assignee: { accountId: 'me', displayName: 'Budi' } });

beforeEach(async () => {
  root = workspaceTmp('task-bb-');
  jira = newMockState({ projectStatuses: { PRJ: [{ id: '1', name: 'To Do', category: 'new' }] }, issues: [issue(1), issue(2), issue(3)] });
  bb = newBbState({
    repos: {
      api: emptyRepo({
        prs: [
          { id: 11, title: 'PRJ-1 fix login', source: 'feature/login', updated: '2025-03-01T10:00:00Z', author: 'Siti', reviewers: [{ name: 'Budi', approved: true }, { name: 'Andi', approved: false }] },
          { id: 12, title: 'Unrelated cleanup', source: 'chore/cleanup', updated: '2025-03-01T11:00:00Z' },
        ],
        branches: [{ name: 'feature/PRJ-2-report', date: '2025-03-01T09:00:00Z' }, { name: 'main', date: '2025-03-01T08:00:00Z' }],
        commits: { 11: [{ hash: 'abc1234def5678', message: 'Fix the login\n\nbody', author: 'Siti', date: '2025-03-01T09:30:00Z' }] },
      }),
    },
  });
  const j = await startMockJira(jira);
  const b = await startMockBitbucket(bb);
  jiraUrl = j.url;
  bbUrl = b.url;
  stops = [j.close, b.close];
});
afterEach(async () => {
  await Promise.all(stops.map((s) => s()));
  rmSync(root, { recursive: true, force: true });
});

describe('Bitbucket sync through the API', () => {
  let http: ReturnType<typeof request>;
  const boot = async () => (await http.get('/api/task/bootstrap')).body;
  const configure = async (bbOver: Record<string, unknown> = {}) => {
    const r = await http.put('/api/task/settings').send({
      jira: { enabled: true, baseUrl: jiraUrl, email: jira.email, token: jira.token },
      bitbucket: { enabled: true, baseUrl: bbUrl, workspace: 'acme', repos: ['api'], email: bb.email, token: bb.token, ...bbOver },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  beforeEach(async () => {
    const app = createApp({ dataDir: path.join(root, 'collections') });
    http = request(app.app);
  });

  it('links pull requests and branches to Jira tasks by key; commits only for linked PRs; no notifications on the first run', async () => {
    await configure();
    await http.post('/api/task/tasks').send({ title: 'PRJ-1 tugas lokal dengan key yang sama' });
    const r = await http.post('/api/task/sync').send();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.jira).toMatchObject({ created: 3 });
    expect(r.body.bitbucket).toMatchObject({ prs: 1, branches: 1, tasks: 2, full: true });
    expect(r.body.errors).toEqual([]);
    const b = await boot();
    const t1 = b.tasks.find((t: any) => t.jira?.key === 'PRJ-1');
    expect(t1.bitbucket.prs).toHaveLength(1);
    expect(t1.bitbucket.prs[0]).toMatchObject({
      id: 11, repo: 'api', title: 'PRJ-1 fix login', state: 'OPEN', author: 'Siti', sourceBranch: 'feature/login', destinationBranch: 'main',
      url: 'https://bitbucket.org/acme/api/pull-requests/11', reviewers: [{ name: 'Budi', approved: true }, { name: 'Andi', approved: false }],
      commits: [{ hash: 'abc1234def56', message: 'Fix the login', author: 'Siti', date: '2025-03-01T09:30:00Z' }],
    });
    const t2 = b.tasks.find((t: any) => t.jira?.key === 'PRJ-2');
    expect(t2.bitbucket).toMatchObject({ prs: [], branches: [{ repo: 'api', name: 'feature/PRJ-2-report' }] });
    expect(b.tasks.find((t: any) => t.jira?.key === 'PRJ-3').bitbucket).toBeUndefined();
    expect(b.tasks.find((t: any) => !t.jira).bitbucket).toBeUndefined();
    expect(b.bitbucket).toMatchObject({ configured: true, counts: { prs: 1, branches: 1, tasks: 2 } });
    // commits were read for the linked PR only; every request was a GET
    expect(bb.requests.filter((q) => q.path.endsWith('/commits')).map((q) => q.path)).toEqual(['/2.0/repositories/acme/api/pullrequests/11/commits']);
    expect(bb.requests.every((q) => q.method === 'GET')).toBe(true);
    const kinds = (await http.get('/api/task/notifications')).body.items.map((n: any) => n.kind);
    expect(kinds.filter((k: string) => k.startsWith('pr-'))).toEqual([]);
  });

  it('later runs notify about new and merged pull requests, once, and refetch commits only for changed ones', async () => {
    await configure();
    await http.post('/api/task/sync').send();
    bb.requests.length = 0;
    const repo = bb.repos.api;
    repo.prs[0] = { ...repo.prs[0], state: 'MERGED', updated: nowIso() };
    repo.prs.push({ id: 13, title: 'PRJ-3 add export', source: 'feature/export', updated: nowIso() });
    repo.commits[13] = [{ hash: 'fedcba987654', message: 'Add export', author: 'Andi', date: nowIso() }];
    const r = await http.post('/api/task/sync').send();
    expect(r.body.bitbucket).toMatchObject({ full: false });
    const b = await boot();
    expect(b.tasks.find((t: any) => t.jira.key === 'PRJ-1').bitbucket.prs[0].state).toBe('MERGED');
    expect(b.tasks.find((t: any) => t.jira.key === 'PRJ-3').bitbucket.prs[0]).toMatchObject({ id: 13, commits: [{ hash: 'fedcba987654' }] });
    const keys = (await http.get('/api/task/notifications')).body.items.map((n: any) => n.key).filter((k: string) => k.startsWith('pr-')).sort();
    expect(keys).toEqual(['pr-merged:api#11', 'pr-new:api#13']);
    expect(bb.requests.filter((q) => q.path.endsWith('/commits')).map((q) => q.path.split('/').at(-2)).sort()).toEqual(['11', '13']);
    // a third run with nothing new: no duplicates, no commit reads
    bb.requests.length = 0;
    await http.post('/api/task/sync').send();
    expect((await http.get('/api/task/notifications')).body.items.filter((n: any) => n.kind.startsWith('pr-'))).toHaveLength(2);
    expect(bb.requests.filter((q) => q.path.endsWith('/commits'))).toHaveLength(0);
  });

  it('a Bitbucket failure does not undo Jira; both failing gives one error', async () => {
    await configure();
    bb.token = 'rotated';
    const r = await http.post('/api/task/sync').send();
    expect(r.status).toBe(200);
    expect(r.body.jira.created).toBe(3);
    expect(r.body.bitbucket).toBeUndefined();
    expect(r.body.errors).toEqual([expect.stringContaining('Bitbucket: Autentikasi Bitbucket gagal')]);
    expect((await boot()).tasks).toHaveLength(3);
    expect((await boot()).bitbucket.lastError).toContain('Autentikasi Bitbucket gagal');
    jira.token = 'rotated';
    const both = await http.post('/api/task/sync').send();
    expect(both.status).toBe(502);
    expect(both.body.error).toContain('Jira: Autentikasi Jira gagal');
    expect(both.body.error).toContain('Bitbucket: Autentikasi Bitbucket gagal');
  });

  it('a missing repository fails the whole Bitbucket part and changes no links', async () => {
    await configure();
    await http.post('/api/task/sync').send();
    const before = (await boot()).tasks.map((t: any) => t.bitbucket);
    await http.put('/api/task/settings').send({ bitbucket: { repos: ['api', 'ghost'] } });
    const r = await http.post('/api/task/sync').send();
    expect(r.body.errors).toEqual([expect.stringContaining('Workspace atau repository tidak ditemukan')]);
    expect((await boot()).tasks.map((t: any) => t.bitbucket)).toEqual(before);
  });

  it('rate limit: waits once for Retry-After, else reports it', async () => {
    await configure();
    bb.failWith = { status: 429, times: 5, retryAfter: 1 };
    const r = await http.post('/api/task/sync').send();
    expect(r.body.errors[0]).toContain('429');
  }, 15000);

  it('test connection and repository list; settings validation', async () => {
    await configure();
    expect((await http.post('/api/task/bitbucket/test').send()).body).toEqual({ displayName: 'Budi BB' });
    expect((await http.get('/api/task/bitbucket/repos')).body.repos).toEqual([{ slug: 'api', name: 'Repo api' }]);
    for (const bad of [{ workspace: '../x' }, { repos: ['a/b'] }, { baseUrl: 'https://evil.com' }, { enabled: true, repos: [] }]) {
      expect((await http.put('/api/task/settings').send({ bitbucket: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    await http.put('/api/task/settings').send({ bitbucket: { enabled: false, token: null } });
    const noTok = await http.post('/api/task/bitbucket/test').send();
    expect(noTok.status).toBe(400);
    expect(noTok.body.error).toBe('Token Bitbucket belum diisi di Pengaturan.');
    expect((await http.post('/api/task/sync').send()).status).toBe(200); // only Jira is still on
  });

  it('sync with nothing enabled is refused', async () => {
    const r = await http.post('/api/task/sync').send();
    expect(r.status).toBe(400);
  });

  it('the Bitbucket token never appears in responses or task files', async () => {
    await configure();
    const bodies = [
      JSON.stringify((await http.post('/api/task/sync').send()).body),
      JSON.stringify(await boot()),
      JSON.stringify((await http.get('/api/task/settings')).body),
      JSON.stringify((await http.get('/api/task/bitbucket/repos')).body),
      JSON.stringify((await http.get('/api/task/settings')).body),
    ];
    bb.token = 'changed';
    bodies.push(JSON.stringify((await http.post('/api/task/sync').send()).body));
    for (const b of bodies) expect(b).not.toContain('bb-token-value-456');
    const dir = path.join(root, 'task');
    for (const f of readdirSync(dir)) expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toContain('bb-token-value-456');
  });
});

describe('full vs incremental runs', () => {
  it('an incremental run keeps old links; the daily full run drops links that no longer match', async () => {
    const dir = workspaceTmp('task-bb-full-');
    try {
      const store = new TaskStore(path.join(dir, 'task'));
      await store.putSettings({
        jira: { enabled: true, baseUrl: jiraUrl, email: jira.email, token: jira.token },
        bitbucket: { enabled: true, baseUrl: bbUrl, workspace: 'acme', repos: ['api'], email: bb.email, token: bb.token },
      });
      let now = new Date('2025-03-02T00:00:00Z');
      const jsync = new JiraSync(store, { now: () => now });
      const bsync = new BitbucketSync(store, { now: () => now });
      await jsync.run();
      expect((await bsync.run()).full).toBe(true);
      const linked = async () => (await store.bootstrap()).tasks.filter((t) => t.bitbucket?.prs.length).map((t) => t.jira!.key);
      expect(await linked()).toEqual(['PRJ-1']);

      // the PR no longer mentions the key (title edited long ago: its update time is old)
      bb.repos.api.prs[0] = { ...bb.repos.api.prs[0], title: 'renamed', source: 'feature/login' };
      now = new Date('2025-03-02T02:00:00Z');
      expect((await bsync.run()).full).toBe(false);
      expect(await linked()).toEqual(['PRJ-1']); // incremental: nothing re-read, nothing cleared
      now = new Date('2025-03-03T01:00:00Z');
      expect((await bsync.run()).full).toBe(true);
      expect(await linked()).toEqual([]); // full run: the link is gone
      expect((await store.bootstrap()).tasks.find((t) => t.jira?.key === 'PRJ-1')!.bitbucket).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a new Jira task or a changed repository choice triggers a full run, so old pull requests get linked', async () => {
    const dir = workspaceTmp('task-bb-scope-');
    try {
      const store = new TaskStore(path.join(dir, 'task'));
      await store.putSettings({
        jira: { enabled: true, baseUrl: jiraUrl, email: jira.email, token: jira.token },
        bitbucket: { enabled: true, baseUrl: bbUrl, workspace: 'acme', repos: ['api'], email: bb.email, token: bb.token },
      });
      const now = new Date('2025-03-02T00:00:00Z');
      const jsync = new JiraSync(store, { now: () => now });
      const bsync = new BitbucketSync(store, { now: () => now });
      await jsync.run();
      expect((await bsync.run()).full).toBe(true);
      expect((await bsync.run()).full).toBe(false); // nothing changed: incremental
      // an issue is assigned to me later, but its pull request is old
      bb.repos.api.prs.push({ id: 20, title: 'PRJ-4 old work', source: 'feature/old', updated: '2025-01-01T00:00:00Z' });
      jira.issues.push(issue(4));
      await jsync.run();
      const r = await bsync.run();
      expect(r.full).toBe(true);
      const t4 = (await store.bootstrap()).tasks.find((t) => t.jira?.key === 'PRJ-4')!;
      expect(t4.bitbucket?.prs.map((p) => p.id)).toEqual([20]);
      expect((await bsync.run()).full).toBe(false);
      // watching another repository
      bb.repos.web = emptyRepo({ branches: [{ name: 'fix/PRJ-3-typo', date: '2025-01-01T00:00:00Z' }] });
      await store.putSettings({ bitbucket: { repos: ['api', 'web'] } });
      expect((await bsync.run()).full).toBe(true);
      expect((await store.bootstrap()).tasks.find((t) => t.jira?.key === 'PRJ-3')!.bitbucket?.branches).toEqual([expect.objectContaining({ repo: 'web', name: 'fix/PRJ-3-typo' })]);
      // links found for tasks a full run had not covered yet do not count as new pull requests
      expect((await store.listNotifications()).items.filter((n) => n.kind.startsWith('pr-'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
