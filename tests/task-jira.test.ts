import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TaskStore } from '../server/task/store.js';
import { workspaceTmp } from './tmpDir.js';
import { adfToText } from '../server/task/jira/adf.js';
import { JiraClient, JiraError } from '../server/task/jira/client.js';
import { categoryFromJira, mapComments, mapIssue, mapProjectStatuses } from '../server/task/jira/map.js';
import { planSync } from '../server/task/jira/sync.js';
import { priorityFromJira, validateJiraConfig, defaultJiraConfig, validateToken, type JiraSnapshot, type Status, type Task } from '../shared/task.js';
import { adfDoc, issueJson, newMockState, startMockJira, type MockJiraState } from './helpers/mockJira.js';

describe('adfToText', () => {
  it('converts paragraphs, lists, code, mentions and links to plain text', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Judul' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Halo ' }, { type: 'mention', attrs: { text: '@Budi' } }, { type: 'hardBreak' }, { type: 'inlineCard', attrs: { url: 'https://x.test/a' } }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'satu' }] }] }, { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'dua' }] }] }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] },
        { type: 'codeBlock', content: [{ type: 'text', text: 'let x = 1' }] },
        { type: 'mediaSingle', content: [{ type: 'media' }] },
        { type: 'somethingNew', content: [{ type: 'text', text: 'tetap terbaca' }] },
      ],
    };
    const t = adfToText(doc);
    expect(t).toContain('Judul');
    expect(t).toContain('Halo @Budi\nhttps://x.test/a');
    expect(t).toContain('- satu\n- dua');
    expect(t).toContain('1. a');
    expect(t).toContain('    let x = 1');
    expect(t).toContain('[lampiran]');
    expect(t).toContain('tetap terbaca');
  });
  it('never returns markup as markup: html in text stays literal text; caps length; tolerates junk', () => {
    expect(adfToText(adfDoc('<script>alert(1)</script>'))).toBe('<script>alert(1)</script>');
    expect(adfToText(adfDoc('x'.repeat(50)), 10)).toHaveLength(10);
    expect(adfToText(null)).toBe('');
    expect(adfToText('teks biasa')).toBe('teks biasa');
    expect(adfToText({ type: 'doc', content: 5 })).toBe('');
    let deep: any = { type: 'text', text: 'dalam' };
    for (let i = 0; i < 200; i++) deep = { type: 'blockquote', content: [deep] };
    expect(() => adfToText({ type: 'doc', content: [deep] })).not.toThrow();
  });
});

describe('mapping', () => {
  const base = 'https://acme.atlassian.net';
  it('maps status categories', () => {
    expect(categoryFromJira('new')).toBe('todo');
    expect(categoryFromJira('indeterminate')).toBe('doing');
    expect(categoryFromJira('done')).toBe('done');
    expect(categoryFromJira('weird')).toBe('doing');
    expect(categoryFromJira(undefined)).toBe('doing');
  });
  it('maps a full issue', () => {
    const raw = issueJson({
      key: 'PRJ-7', summary: 'Fix login', status: { id: '3', name: 'In Review', category: 'indeterminate' }, priority: 'High',
      assignee: { accountId: 'a1', displayName: 'Budi' }, duedate: '2025-06-01', labels: ['be', 'urgent'], description: adfDoc('Deskripsi'),
      subtasks: [{ key: 'PRJ-8', summary: 'sub', status: { name: 'Done', category: 'done' } }],
    });
    const s = mapIssue(raw, base, '2025-01-01T00:00:00.000Z')!;
    expect(s).toMatchObject({
      key: 'PRJ-7', url: `${base}/browse/PRJ-7`, projectKey: 'PRJ', summary: 'Fix login', description: 'Deskripsi', statusId: 'jira:PRJ:3',
      priorityName: 'High', dueDate: '2025-06-01', labels: ['be', 'urgent'], assignee: { accountId: 'a1', displayName: 'Budi', avatarUrl: 'http://127.0.0.1/avatar.png' },
      subtasks: [{ key: 'PRJ-8', summary: 'sub', statusName: 'Done', category: 'done' }],
    });
  });
  it('rejects junk and sanitizes hostile values', () => {
    expect(mapIssue(null, base, 'x')).toBeNull();
    expect(mapIssue({ key: '../etc', fields: {} }, base, 'x')).toBeNull();
    expect(mapIssue({ key: 'PRJ-1', fields: { status: {} } }, base, 'x')).toBeNull();
    const raw = issueJson({ key: 'PRJ-2', summary: 'x'.repeat(1000), status: { id: '1', name: 'A', category: 'new' } });
    (raw.fields as any).assignee = { accountId: 'a', displayName: 'Eve', avatarUrls: { '48x48': 'javascript:alert(1)' } };
    (raw.fields as any).duedate = 'besok';
    const s = mapIssue(raw, base, 'x')!;
    expect(s.summary).toHaveLength(300);
    expect(s.assignee?.avatarUrl).toBeUndefined();
    expect(s.dueDate).toBeUndefined();
  });
  it('flattens project statuses in order without duplicates', () => {
    const json = [{ statuses: [{ id: '1', name: 'Backlog', statusCategory: { key: 'new' } }, { id: '2', name: 'Doing', statusCategory: { key: 'indeterminate' } }] }, { statuses: [{ id: '2', name: 'Doing', statusCategory: { key: 'indeterminate' } }, { id: '3', name: 'Done', statusCategory: { key: 'done' } }] }];
    const st = mapProjectStatuses('PRJ', json);
    expect(st.map((s) => [s.id, s.order, s.category, s.source])).toEqual([['jira:PRJ:1', 0, 'todo', 'jira'], ['jira:PRJ:2', 1, 'doing', 'jira'], ['jira:PRJ:3', 2, 'done', 'jira']]);
    expect(mapProjectStatuses('PRJ', 'nope')).toEqual([]);
  });
  it('maps comments to read-only Jira comments', () => {
    const c = mapComments({ comments: [{ id: '55', author: { displayName: 'Siti' }, created: '2025-01-02T03:04:05.000+0000', body: adfDoc('Isi') }, { id: '', body: adfDoc('x') }] });
    expect(c).toEqual([{ id: 'jira_55', body: 'Isi', createdAt: '2025-01-02T03:04:05.000Z', source: 'jira', author: 'Siti' }]);
  });
  it('priority names', () => {
    expect([priorityFromJira('Highest'), priorityFromJira('high'), priorityFromJira('Medium'), priorityFromJira('Low'), priorityFromJira('Lowest'), priorityFromJira(undefined), priorityFromJira('Custom')]).toEqual(['highest', 'high', 'medium', 'low', 'lowest', 'medium', 'medium']);
  });
});

describe('planSync', () => {
  const statuses: Status[] = [
    { id: 'jira:PRJ:1', name: 'To Do', category: 'todo', source: 'jira', order: 0 },
    { id: 'jira:PRJ:2', name: 'Doing', category: 'doing', source: 'jira', order: 1 },
  ];
  const snap = (key: string, o: Partial<JiraSnapshot> = {}): JiraSnapshot => ({
    key, url: `u/${key}`, projectKey: 'PRJ', projectName: 'P', summary: `S ${key}`, description: '', statusId: 'jira:PRJ:1', labels: [], subtasks: [], lastSyncedAt: 'T1', ...o,
  });
  let n = 0;
  const run = (existing: Task[], snapshots: JiraSnapshot[], capped = false, now = '2025-02-02T00:00:00.000Z') =>
    planSync({ existing, snapshots, statuses, defaultListId: 'l_inbox', now, capped, makeId: () => `t_new${++n}` });

  it('creates tasks in the default list with a Jira-assigned notification', () => {
    const r = run([], [snap('PRJ-1', { priorityName: 'High', dueDate: '2025-03-01' })]);
    expect(r.counts).toEqual({ created: 1, updated: 0, missing: 0, restored: 0 });
    expect(r.tasks[0]).toMatchObject({ title: 'S PRJ-1', listId: 'l_inbox', priority: 'high', dueDate: '2025-03-01', statusId: 'jira:PRJ:1', archived: false });
    expect(r.notes.map((x) => x.key)).toEqual(['jira-assigned:PRJ-1']);
  });
  it('updates Jira fields only, keeps local fields and list, notifies on status change', () => {
    const first = run([], [snap('PRJ-1')]).tasks;
    const t = first[0];
    t.labels = ['mine']; t.checklist = [{ id: 'c', text: 'x', done: false }]; t.listId = 'l_work'; t.rank = 5;
    const r = run(first, [snap('PRJ-1', { summary: 'Baru', statusId: 'jira:PRJ:2', labels: ['jl'] })]);
    expect(r.counts.updated).toBe(1);
    expect(r.tasks).toHaveLength(1);
    expect(r.tasks[0]).toMatchObject({ title: 'Baru', statusId: 'jira:PRJ:2', labels: ['mine'], listId: 'l_work', rank: 5 });
    expect(r.tasks[0].checklist).toHaveLength(1);
    expect(r.notes).toEqual([expect.objectContaining({ key: 'jira-status:PRJ-1:jira:PRJ:2', message: 'PRJ-1: To Do → Doing' })]);
  });
  it('an unchanged issue is not counted as updated and keeps updatedAt', () => {
    const first = run([], [snap('PRJ-1')], false, '2025-01-01T00:00:00.000Z').tasks;
    const r = run(first, [snap('PRJ-1', { lastSyncedAt: 'T9' })]);
    expect(r.counts).toEqual({ created: 0, updated: 0, missing: 0, restored: 0 });
    expect(r.tasks[0].updatedAt).toBe('2025-01-01T00:00:00.000Z');
    expect(r.tasks[0].jira!.lastSyncedAt).toBe('T9');
    expect(r.notes).toEqual([]);
  });
  it('archives vanished issues (never deletes), restores them, and respects user archive', () => {
    const first = run([], [snap('PRJ-1'), snap('PRJ-2')]).tasks;
    first[1].archived = true; first[1].archivedBy = 'user';
    const gone = run(first, []);
    expect(gone.counts.missing).toBe(2);
    expect(gone.tasks).toHaveLength(2);
    expect(gone.tasks[0]).toMatchObject({ archived: true, archivedBy: 'sync' });
    expect(gone.tasks[0].jira!.missingSince).toBe('2025-02-02');
    expect(gone.tasks[1]).toMatchObject({ archived: true, archivedBy: 'user' });
    expect(run(gone.tasks, []).counts.missing).toBe(0);
    const back = run(gone.tasks, [snap('PRJ-1'), snap('PRJ-2')]);
    expect(back.counts.restored).toBe(2);
    expect(back.tasks[0]).toMatchObject({ archived: false });
    expect(back.tasks[0].jira!.missingSince).toBeUndefined();
    expect(back.tasks[1]).toMatchObject({ archived: true, archivedBy: 'user' });
  });
  it('when the search was capped nothing is marked missing', () => {
    const first = run([], [snap('PRJ-1')]).tasks;
    expect(run(first, [], true).counts.missing).toBe(0);
  });
  it('local tasks are untouched', () => {
    const local: Task = { id: 'tl', title: 'lokal', description: '', statusId: 'st_todo', priority: 'medium', labels: [], checklist: [], comments: [], listId: 'l_inbox', rank: 1, archived: false, createdAt: 'a', updatedAt: 'a' };
    const r = run([local], []);
    expect(r.tasks[0]).toEqual(local);
    expect(r.counts.missing).toBe(0);
  });
});

describe('config validation', () => {
  it('requires URL, email and a stored token to enable; validates ranges and URL', () => {
    const cur = defaultJiraConfig();
    expect(validateJiraConfig({ enabled: true }, cur, false).ok).toBe(false);
    expect(validateJiraConfig({ enabled: true, baseUrl: 'https://acme.atlassian.net', email: 'a@b.co' }, cur, false).ok).toBe(false);
    const ok = validateJiraConfig({ enabled: true, baseUrl: 'https://acme.atlassian.net/', email: 'a@b.co', intervalMin: 30 }, cur, true);
    expect(ok).toMatchObject({ ok: true, value: { baseUrl: 'https://acme.atlassian.net', intervalMin: 30 } });
    expect(validateJiraConfig({ baseUrl: 'https://evil.com' }, cur).ok).toBe(false);
    expect(validateJiraConfig({ intervalMin: 4 }, cur).ok).toBe(false);
    expect(validateJiraConfig({ intervalMin: 121 }, cur).ok).toBe(false);
    expect(validateJiraConfig({ jql: 'x'.repeat(2001) }, cur).ok).toBe(false);
    expect(validateJiraConfig({ email: 'bukan email' }, cur).ok).toBe(false);
    expect(validateJiraConfig({ jql: '  ' }, { ...cur, jql: 'custom' })).toMatchObject({ ok: true, value: { jql: defaultJiraConfig().jql } });
  });
  it('the token field: empty keeps, null removes, text replaces; spaces and control characters are refused', () => {
    expect(validateToken(undefined)).toEqual({ ok: true, value: undefined });
    expect(validateToken('')).toEqual({ ok: true, value: undefined });
    expect(validateToken('   ')).toEqual({ ok: true, value: undefined });
    expect(validateToken(null)).toEqual({ ok: true, value: null });
    expect(validateToken('  ATATT3xFfGF0abc=  ')).toEqual({ ok: true, value: 'ATATT3xFfGF0abc=' });
    for (const bad of ['has space', 'new\nline', 'tab\there', 'x'.repeat(2049), 42, {}]) expect(validateToken(bad).ok, String(bad)).toBe(false);
  });
  it('a token inside the Jira config is ignored by the config itself', () => {
    const r = validateJiraConfig({ token: 'LEAK', baseUrl: 'https://acme.atlassian.net' }, defaultJiraConfig());
    expect(r.ok && JSON.stringify(r.value)).not.toContain('LEAK');
  });
});

describe('JiraClient against a local mock', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((c) => c()));
  });
  async function setup(over: Partial<MockJiraState> = {}) {
    const state = newMockState(over);
    const srv = await startMockJira(state);
    closers.push(srv.close);
    const client = new JiraClient({ baseUrl: srv.url, email: state.email, sleep: async () => {} }, state.token);
    return { state, client, url: srv.url };
  }
  const mkIssues = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `PRJ-${i + 1}`, summary: `S${i + 1}`, status: { id: '1', name: 'To Do', category: 'new' as const } }));

  it('pages through results with nextPageToken and sends only GET', async () => {
    const { state, client } = await setup({ issues: mkIssues(250), pageSize: 100 });
    const r = await client.searchIssues('assignee = currentUser()');
    expect(r.issues).toHaveLength(250);
    expect(r.capped).toBe(false);
    expect(state.requests.filter((q) => q.path.endsWith('/search/jql'))).toHaveLength(3);
    expect(state.requests.every((q) => q.method === 'GET')).toBe(true);
    expect(state.requests[0].query).toContain('jql=assignee%20%3D%20currentUser()');
    expect(state.requests[0].query).toContain('fields=summary');
  });
  it('stops at 2,000 issues and says it was capped', async () => {
    const { client } = await setup({ issues: mkIssues(2300), pageSize: 100 });
    const r = await client.searchIssues('x');
    expect(r.issues).toHaveLength(2000);
    expect(r.capped).toBe(true);
  });
  it('maps 401, 404 and 400 to readable errors', async () => {
    const { url, state } = await setup();
    const bad = new JiraClient({ baseUrl: url, email: state.email }, 'wrong-token');
    await expect(bad.myself()).rejects.toMatchObject({ kind: 'auth', message: 'Autentikasi Jira gagal. Periksa email dan token.' });
    const { client } = await setup();
    await expect(client.projectStatuses('NOPE')).rejects.toMatchObject({ kind: 'not-found' });
    const s2 = await setup({ failSearch: { status: 400, times: 1, body: { errorMessages: ["Error in the JQL Query: bad\nline"] } } });
    await expect(s2.client.searchIssues('???')).rejects.toMatchObject({ kind: 'bad-request', message: expect.stringContaining('Error in the JQL Query') });
  });
  it('waits for Retry-After once on 429, then gives up', async () => {
    const waits: number[] = [];
    const s = await setup({ issues: mkIssues(1), failSearch: { status: 429, times: 1, retryAfter: 3 } });
    const c = new JiraClient({ baseUrl: s.url, email: s.state.email, sleep: async (ms) => void waits.push(ms) }, s.state.token);
    expect((await c.searchIssues('x')).issues).toHaveLength(1);
    expect(waits).toEqual([3000]);
    const s2 = await setup({ failSearch: { status: 429, times: 5, retryAfter: 999 } });
    const c2 = new JiraClient({ baseUrl: s2.url, email: s2.state.email, sleep: async (ms) => void waits.push(ms) }, s2.state.token);
    await expect(c2.searchIssues('x')).rejects.toMatchObject({ kind: 'rate-limit' });
    expect(waits.at(-1)).toBe(30_000);
  });
  it('validates keys before building paths and never throws raw network detail', async () => {
    const { client } = await setup();
    expect(() => client.comments('../../x')).toThrow(JiraError);
    expect(() => client.projectStatuses('a/b')).toThrow(JiraError);
    const down = new JiraClient({ baseUrl: 'http://127.0.0.1:1', email: 'a@b.co' }, 'TOKEN-SECRET-XYZ');
    const err = (await down.myself().catch((e) => e)) as JiraError;
    expect(err.kind).toBe('network');
    expect(err.message).not.toContain('TOKEN-SECRET-XYZ');
    expect(err.message).not.toContain('Basic');
  });
});

describe('token storage in the Task folder', () => {
  // These tests check the key file, so the key must not come from the environment.
  beforeAll(() => {
    delete process.env.TASK_MASTER_KEY;
  });
  const TOKEN = 'ATATT3x-super-secret-token-123=';
  const cfg = { baseUrl: 'https://acme.atlassian.net', email: 'a@b.co' };
  const withDir = async (fn: (dir: string) => Promise<void>) => {
    const dir = workspaceTmp('task-vault-');
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('stores the token encrypted, reports only hasToken, and reads it back on the server', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      const pub = await store.putSettings({ jira: { ...cfg, token: TOKEN, enabled: true } });
      expect(pub.jira.hasToken).toBe(true);
      expect(JSON.stringify(pub)).not.toContain(TOKEN);
      expect(JSON.stringify(await store.bootstrap())).not.toContain(TOKEN);
      expect(await store.getToken('jira')).toBe(TOKEN);
      expect(await store.getToken('bitbucket')).toBeNull();
      // nothing in any file is the plain token, and the secret files are private
      for (const f of ['credentials.json', 'settings.json', '.master.key']) {
        const file = path.join(dir, f);
        expect(existsSync(file), f).toBe(true);
        expect(readFileSync(file, 'utf8'), f).not.toContain(TOKEN);
        expect(statSync(file).mode & 0o777, f).toBe(0o600);
      }
      expect(JSON.parse(readFileSync(path.join(dir, 'credentials.json'), 'utf8')).jira).toMatchObject({ __enc: 1 });
      // a new store (restart) still reads it
      expect(await new TaskStore(dir).getToken('jira')).toBe(TOKEN);
    });
  });
  it('blank keeps the token, a new value replaces it, null removes it', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      await store.putSettings({ jira: { ...cfg, token: TOKEN } });
      await store.putSettings({ jira: { email: 'new@b.co', token: '' } });
      expect(await store.getToken('jira')).toBe(TOKEN);
      expect((await store.bootstrap()).settings.jira.email).toBe('new@b.co');
      await store.putSettings({ jira: { token: 'replacement-token' } });
      expect(await store.getToken('jira')).toBe('replacement-token');
      expect(readFileSync(path.join(dir, 'credentials.json'), 'utf8')).not.toContain('replacement-token');
      const pub = await store.putSettings({ jira: { token: null } });
      expect(pub.jira.hasToken).toBe(false);
      expect(await store.getToken('jira')).toBeNull();
    });
  });
  it('cannot enable sync without a token, and removing the token needs sync switched off', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      await expect(store.putSettings({ jira: { ...cfg, enabled: true } })).rejects.toMatchObject({ status: 400 });
      await store.putSettings({ jira: { ...cfg, enabled: true, token: TOKEN } });
      await expect(store.putSettings({ jira: { token: null } })).rejects.toMatchObject({ status: 400 });
      expect(await store.getToken('jira')).toBe(TOKEN); // the refused update changed nothing
      await store.putSettings({ jira: { enabled: false, token: null } });
      expect(await store.getToken('jira')).toBeNull();
    });
  });
  it('an invalid update writes neither the token nor the settings', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      await expect(store.putSettings({ jira: { baseUrl: 'https://evil.com', token: TOKEN } })).rejects.toMatchObject({ status: 400 });
      expect(await store.getToken('jira')).toBeNull();
      expect(existsSync(path.join(dir, 'credentials.json'))).toBe(false);
      await expect(store.putSettings({ jira: { token: 'has space' } })).rejects.toMatchObject({ status: 400 });
    });
  });
  it('Jira and Bitbucket tokens are kept apart', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      await store.putSettings({ jira: { token: 'jira-token-1' }, bitbucket: { token: 'bb-token-2' } });
      expect(await store.getToken('jira')).toBe('jira-token-1');
      expect(await store.getToken('bitbucket')).toBe('bb-token-2');
      await store.putSettings({ bitbucket: { token: null } });
      expect(await store.getToken('jira')).toBe('jira-token-1');
    });
  });
  it('a changed encryption key gives a clear message instead of a crash', async () => {
    await withDir(async (dir) => {
      await new TaskStore(dir).putSettings({ jira: { token: TOKEN } });
      writeFileSync(path.join(dir, '.master.key'), 'f'.repeat(64), { mode: 0o600 });
      const err = await new TaskStore(dir).getToken('jira').catch((e) => e);
      expect(err).toMatchObject({ status: 500 });
      expect(String(err.message)).toContain('Isi token lagi');
      expect(String(err.message)).not.toContain(TOKEN);
      // the page still loads, with the token reported as stored
      expect((await new TaskStore(dir).bootstrap()).settings.jira.hasToken).toBe(true);
    });
  });
  it('old settings that held a Secret Manager reference load without it', async () => {
    await withDir(async (dir) => {
      const store = new TaskStore(dir);
      await store.putSettings({ jira: cfg });
      const file = path.join(dir, 'settings.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      doc.settings.jira.token = { projectId: 'p1', environment: 'dev', folderPath: '/', key: 'JIRA_TOKEN' };
      doc.settings.jira.enabled = true;
      writeFileSync(file, JSON.stringify(doc));
      const b = await new TaskStore(dir).bootstrap();
      expect(b.settings.jira).toMatchObject({ enabled: true, hasToken: false });
      expect('token' in b.settings.jira).toBe(false);
      expect(b.jira.configured).toBe(false);
    });
  });
});
