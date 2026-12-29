import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { adfDoc, newMockState, startMockJira, type MockIssue, type MockJiraState } from './helpers/mockJira.js';

type Http = ReturnType<typeof request>;
let root: string;
let http: Http;
let state: MockJiraState;
let jiraUrl: string;
let stop: () => Promise<void>;

const issue = (n: number, o: Partial<MockIssue> = {}): MockIssue => ({
  key: `PRJ-${n}`, summary: `Issue ${n}`, status: { id: '1', name: 'To Do', category: 'new' },
  assignee: { accountId: 'me', displayName: 'Budi Tester' }, ...o,
});
const STATUSES = [{ id: '1', name: 'To Do', category: 'new' as const }, { id: '2', name: 'In Review', category: 'indeterminate' as const }, { id: '3', name: 'Done', category: 'done' as const }];

async function configure(over: Record<string, unknown> = {}) {
  const r = await http.put('/api/task/settings').send({ jira: { enabled: true, baseUrl: jiraUrl, email: state.email, token: state.token, ...over } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.jira.hasToken).toBe(true);
}
const boot = async () => (await http.get('/api/task/bootstrap')).body;

beforeEach(async () => {
  root = workspaceTmp('task-jira-api-');
  http = request(createApp({ dataDir: path.join(root, 'collections') }).app);
  state = newMockState({ projectStatuses: { PRJ: STATUSES } });
  const srv = await startMockJira(state);
  jiraUrl = srv.url;
  stop = srv.close;
});
afterEach(async () => {
  await stop();
  rmSync(root, { recursive: true, force: true });
});

describe('Jira sync API', () => {
  it('syncs issues into tasks with Jira statuses, assignee and read-only fields', async () => {
    state.issues = [issue(1, { priority: 'High', duedate: '2030-01-05', labels: ['be'], description: adfDoc('Detail'), status: { id: '2', name: 'In Review', category: 'indeterminate' } }), issue(2)];
    await configure();
    const r = await http.post('/api/task/jira/sync').send();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ created: 2, updated: 0, missing: 0, restored: 0, capped: false });
    const b = await boot();
    expect(b.tasks).toHaveLength(2);
    const t = b.tasks.find((x: any) => x.jira.key === 'PRJ-1');
    expect(t).toMatchObject({ title: 'Issue 1', priority: 'high', dueDate: '2030-01-05', statusId: 'jira:PRJ:2', listId: 'l_inbox', description: 'Detail' });
    expect(t.jira.assignee.displayName).toBe('Budi Tester');
    const jst = b.statuses.filter((s: any) => s.source === 'jira').map((s: any) => [s.name, s.category]);
    expect(jst).toEqual([['To Do', 'todo'], ['In Review', 'doing'], ['Done', 'done']]);
    expect(b.statuses.filter((s: any) => s.source === 'local')).toHaveLength(3);
    expect(b.jira).toMatchObject({ configured: true, counts: { created: 2 } });
    expect(b.jira.lastSyncAt).toBeTruthy();
    expect(state.requests.every((q) => q.method === 'GET')).toBe(true);
    // Jira-managed fields are read-only, local ones are not
    expect((await http.patch(`/api/task/tasks/${t.id}`).send({ title: 'x' })).status).toBe(409);
    expect((await http.patch(`/api/task/tasks/${t.id}`).send({ statusId: 'st_done' })).status).toBe(409);
    const ok = await http.patch(`/api/task/tasks/${t.id}`).send({ labels: ['lokal'], note: 'catatan saya', archived: false });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ labels: ['lokal'], note: 'catatan saya' });
    expect((await http.post(`/api/task/tasks/${t.id}/move`).send({ rank: 3 })).status).toBe(200);
  });

  it('second sync updates only Jira data, keeps local fields, notifies on status change and new issues', async () => {
    state.issues = [issue(1)];
    await configure();
    await http.post('/api/task/jira/sync').send();
    let b = await boot();
    const id = b.tasks[0].id;
    await http.patch(`/api/task/tasks/${id}`).send({ labels: ['mine'], checklist: [{ text: 'c', done: false }] });
    const st = await http.post('/api/task/structure/lists').send({ projectId: 'p_default', name: 'Kerja' });
    const listId = st.body.lists.find((l: any) => l.name === 'Kerja').id;
    await http.post(`/api/task/tasks/${id}/move`).send({ listId });
    state.issues = [issue(1, { summary: 'Judul baru', status: { id: '2', name: 'In Review', category: 'indeterminate' } }), issue(2)];
    const r = await http.post('/api/task/jira/sync').send();
    expect(r.body).toMatchObject({ created: 1, updated: 1 });
    b = await boot();
    const t = b.tasks.find((x: any) => x.id === id);
    expect(t).toMatchObject({ title: 'Judul baru', statusId: 'jira:PRJ:2', labels: ['mine'], listId });
    expect(t.checklist).toHaveLength(1);
    const kinds = (await http.get('/api/task/notifications')).body.items.map((n: any) => n.key).sort();
    expect(kinds).toEqual(['jira-assigned:PRJ-1', 'jira-assigned:PRJ-2', 'jira-status:PRJ-1:jira:PRJ:2']);
    // again: nothing changes, no duplicate notifications
    await http.post('/api/task/jira/sync').send();
    expect((await http.get('/api/task/notifications')).body.items).toHaveLength(3);
  });

  it('archives issues that disappear and restores them when they return', async () => {
    state.issues = [issue(1), issue(2)];
    await configure();
    await http.post('/api/task/jira/sync').send();
    state.issues = [issue(1)];
    expect((await http.post('/api/task/jira/sync').send()).body.missing).toBe(1);
    let b = await boot();
    const gone = b.tasks.find((x: any) => x.jira.key === 'PRJ-2');
    expect(gone).toMatchObject({ archived: true, archivedBy: 'sync' });
    expect(gone.jira.missingSince).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(b.tasks).toHaveLength(2);
    state.issues = [issue(1), issue(2)];
    expect((await http.post('/api/task/jira/sync').send()).body.restored).toBe(1);
    b = await boot();
    expect(b.tasks.find((x: any) => x.jira.key === 'PRJ-2')).toMatchObject({ archived: false });
  });

  it('a failed run changes no task data and remembers the error', async () => {
    state.issues = [issue(1), issue(2)];
    await configure();
    await http.post('/api/task/jira/sync').send();
    const before = (await boot()).tasks;
    state.failSearch = { status: 500, times: 1 };
    const r = await http.post('/api/task/jira/sync').send();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain('500');
    const b = await boot();
    expect(b.tasks).toEqual(before);
    expect(b.jira.lastError).toContain('500');
    state.issues = [issue(1)];
    await http.post('/api/task/jira/sync').send();
    expect((await boot()).jira.lastError).toBeUndefined();
  });

  it('401 gives a clear message; a missing token and disabled sync are reported without calling Jira', async () => {
    state.issues = [issue(1)];
    await configure();
    state.token = 'rotated-token';
    const r = await http.post('/api/task/jira/sync').send();
    expect(r.status).toBe(502);
    expect(r.body.error).toBe('Autentikasi Jira gagal. Periksa email dan token.');
    expect((await http.post('/api/task/jira/test').send()).status).toBe(502);
    // type the new token in Settings: sync works again
    await http.put('/api/task/settings').send({ jira: { token: 'rotated-token' } });
    expect((await http.post('/api/task/jira/sync').send()).status).toBe(200);
    await http.put('/api/task/settings').send({ jira: { enabled: false, token: null } });
    const calls = state.requests.length;
    const m = await http.post('/api/task/jira/sync').send();
    expect(m.status).toBe(400);
    expect(m.body.error).toBe('Sync Jira belum diaktifkan di Pengaturan.');
    await http.put('/api/task/settings').send({ jira: { enabled: true } }).then((r) => expect(r.status).toBe(400));
    expect((await http.post('/api/task/jira/test').send()).body.error).toBe('Token Jira belum diisi di Pengaturan.');
    expect(state.requests.length).toBe(calls);
  });

  it('test connection returns the Jira display name', async () => {
    await configure();
    const r = await http.post('/api/task/jira/test').send();
    expect(r.body).toEqual({ displayName: 'Budi Tester' });
  });

  it('concurrent sync calls share one run', async () => {
    state.issues = Array.from({ length: 5 }, (_, i) => issue(i + 1));
    await configure();
    const [a, b] = await Promise.all([http.post('/api/task/jira/sync').send(), http.post('/api/task/jira/sync').send()]);
    expect(a.body).toEqual(b.body);
    expect(state.requests.filter((q) => q.path.endsWith('/search/jql'))).toHaveLength(1);
    expect((await boot()).tasks).toHaveLength(5);
  });

  it('loads Jira comments on demand and keeps local comments', async () => {
    state.issues = [issue(1)];
    state.comments['PRJ-1'] = [{ id: '9', author: 'Siti', created: '2025-01-01T10:00:00.000+0000', text: 'Sudah dicek' }];
    await configure();
    await http.post('/api/task/jira/sync').send();
    const id = (await boot()).tasks[0].id;
    await http.post(`/api/task/tasks/${id}/comments`).send({ body: 'catatan lokal' });
    const r = await http.get(`/api/task/jira/tasks/${id}/comments`);
    expect(r.status).toBe(200);
    expect(r.body.comments.map((c: any) => [c.source, c.body])).toEqual([['jira', 'Sudah dicek'], ['local', 'catatan lokal']]);
    expect(r.body.jira.commentsFetchedAt).toBeTruthy();
    const jiraCmt = r.body.comments.find((c: any) => c.source === 'jira');
    expect((await http.patch(`/api/task/tasks/${id}/comments/${jiraCmt.id}`).send({ body: 'x' })).status).toBe(409);
    expect((await http.delete(`/api/task/tasks/${id}/comments/${jiraCmt.id}`)).status).toBe(409);
    const local = await http.post('/api/task/tasks').send({ title: 'lokal' });
    expect((await http.get(`/api/task/jira/tasks/${local.body.id}/comments`)).status).toBe(400);
  });

  it('never exposes the token: not in responses, settings or errors, and not in plain text on disk', async () => {
    state.issues = [issue(1)];
    await configure();
    const bodies = [
      JSON.stringify(await boot()),
      JSON.stringify((await http.get('/api/task/settings')).body),
      JSON.stringify((await http.put('/api/task/settings').send({ jira: { email: state.email, token: state.token } })).body),
      JSON.stringify((await http.post('/api/task/jira/sync').send()).body),
      JSON.stringify((await http.post('/api/task/jira/test').send()).body),
    ];
    state.token = 'other';
    bodies.push(JSON.stringify((await http.post('/api/task/jira/sync').send()).body));
    bodies.push(JSON.stringify((await http.put('/api/task/settings').send({ jira: { token: 'bad token with spaces' } })).body));
    for (const b of bodies) expect(b).not.toContain('mock-token-value-123');
    expect((await http.get('/api/task/settings')).body.jira).toMatchObject({ hasToken: true });
    expect('token' in (await http.get('/api/task/settings')).body.jira).toBe(false);
    const dir = path.join(root, 'task');
    for (const f of readdirSync(dir)) expect(readFileSync(path.join(dir, f), 'utf8'), f).not.toContain('mock-token-value-123');
    expect(statSync(path.join(dir, 'credentials.json')).mode & 0o777).toBe(0o600);
    expect(statSync(path.join(dir, 'settings.json')).mode & 0o777).toBe(0o600);
  });

  it('a blank token keeps the stored one, so other settings can change without retyping it', async () => {
    state.issues = [issue(1)];
    await configure();
    const r = await http.put('/api/task/settings').send({ jira: { jql: 'project = PRJ', token: '' } });
    expect(r.body.jira).toMatchObject({ jql: 'project = PRJ', hasToken: true });
    expect((await http.post('/api/task/jira/sync').send()).status).toBe(200);
  });

  it('settings reject hosts outside the allow-list and bad ranges', async () => {
    for (const bad of [{ baseUrl: 'https://evil.com' }, { baseUrl: 'http://10.0.0.1' }, { intervalMin: 1 }, { token: 'two words' }, { token: 123 }]) {
      expect((await http.put('/api/task/settings').send({ jira: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await http.put('/api/task/settings').send({ jira: { enabled: true } })).status).toBe(400);
  });

  it('a JQL error from Jira is shown, and the JQL from settings is what is sent', async () => {
    await configure({ jql: 'project = PRJ ORDER BY created' });
    state.failSearch = { status: 400, times: 1, body: { errorMessages: ["Field 'x' does not exist"] } };
    const r = await http.post('/api/task/jira/sync').send();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("Field 'x' does not exist");
    await http.post('/api/task/jira/sync').send();
    const q = state.requests.filter((x) => x.path.endsWith('/search/jql')).at(-1)!;
    expect(decodeURIComponent(q.query)).toContain('project = PRJ ORDER BY created');
  });

  it('reminders treat Jira tasks in a done category as finished', async () => {
    state.issues = [issue(1, { duedate: '2020-01-01', status: { id: '3', name: 'Done', category: 'done' } }), issue(2, { duedate: '2020-01-01' })];
    await configure();
    await http.post('/api/task/jira/sync').send();
    await http.delete('/api/task/notifications');
    const r = await http.post('/api/task/reminders/check').send({ today: '2025-05-10' });
    expect(r.body.added).toBe(1);
    expect((await http.get('/api/task/notifications')).body.items[0].message).toContain('PRJ-2');
  });
});
