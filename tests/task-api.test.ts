import { rmSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { bearer, makeApp, signUp } from './accountsHelper.js';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
function single() {
  const root = workspaceTmp('task-api-');
  temps.push(root);
  return request(createApp({ dataDir: path.join(root, 'collections') }).app);
}

describe('/api/task (single user)', () => {
  it('bootstrap returns defaults', async () => {
    const r = await single().get('/api/task/bootstrap');
    expect(r.status).toBe(200);
    expect(r.body.tasks).toEqual([]);
    expect(r.body.structure.lists[0].name).toBe('Inbox');
    expect(r.body.statuses.map((s: { name: string }) => s.name)).toEqual(['To Do', 'Doing', 'Done']);
    expect(r.body.unread).toBe(0);
  });
  it('task CRUD, move, comments', async () => {
    const http = single();
    const c = await http.post('/api/task/tasks').send({ title: 'Satu', dueDate: '2025-05-01' });
    expect(c.status).toBe(201);
    const id = c.body.id as string;
    expect((await http.patch(`/api/task/tasks/${id}`).send({ priority: 'high' })).body.priority).toBe('high');
    expect((await http.patch(`/api/task/tasks/${id}`).send({ priority: 'nope' })).status).toBe(400);
    expect((await http.post('/api/task/tasks').send({})).status).toBe(400);
    const cm = await http.post(`/api/task/tasks/${id}/comments`).send({ body: 'hai' });
    expect(cm.status).toBe(201);
    expect((await http.patch(`/api/task/tasks/${id}/comments/${cm.body.id}`).send({ body: 'ubah' })).body.body).toBe('ubah');
    expect((await http.delete(`/api/task/tasks/${id}/comments/${cm.body.id}`)).status).toBe(200);
    const mv = await http.post(`/api/task/tasks/${id}/move`).send({ rank: 5 });
    expect(mv.body.rank).toBe(5);
    expect((await http.delete(`/api/task/tasks/${id}`)).body.deleted).toEqual([id]);
    expect((await http.patch(`/api/task/tasks/${id}`).send({ title: 'x' })).status).toBe(404);
  });
  it('rejects bad ids and unknown structure kinds', async () => {
    const http = single();
    expect((await http.patch('/api/task/tasks/..%2F..%2Fx').send({ title: 'x' })).status).toBe(400);
    expect((await http.post('/api/task/structure/hacks').send({ name: 'x' })).status).toBe(404);
    // errors come back as JSON with a readable message (the single-user app has no shared error handler)
    const bad = await http.post('/api/task/tasks').send({});
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'Title is required.' });
    expect((await http.patch('/api/task/tasks/nope').send({ title: 'x' })).body.error).toBe('Task not found.');
    expect((await http.delete('/api/task/structure/projects/p_default')).status).toBe(400);
  });
  it('structure, statuses, settings, notifications flow', async () => {
    const http = single();
    const p = await http.post('/api/task/structure/projects').send({ name: 'Kerja' });
    expect(p.status).toBe(201);
    const boot = (await http.get('/api/task/bootstrap')).body;
    const put = await http.put('/api/task/statuses').send({ statuses: [...boot.statuses, { name: 'Review', category: 'doing' }] });
    expect(put.body.statuses).toHaveLength(4);
    expect((await http.put('/api/task/statuses').send({ statuses: [] })).status).toBe(400);
    expect((await http.put('/api/task/settings').send({ notifications: { dueSoonDays: 2 } })).body.notifications.dueSoonDays).toBe(2);
    await http.post('/api/task/tasks').send({ title: 'Telat', dueDate: '2020-01-01' });
    const chk = await http.post('/api/task/reminders/check').send({ today: '2025-05-10' });
    expect(chk.body).toEqual({ added: 1, unread: 1 });
    expect((await http.post('/api/task/reminders/check').send({ today: 'x' })).status).toBe(400);
    const list = await http.get('/api/task/notifications');
    expect(list.body.items[0].kind).toBe('overdue');
    expect((await http.post('/api/task/notifications/read').send({ ids: 'all' })).body.unread).toBe(0);
    expect((await http.post('/api/task/notifications/read').send({ ids: 'oops' })).status).toBe(400);
    expect((await http.delete('/api/task/notifications')).status).toBe(200);
  });
});

describe('/api/task (multi user)', () => {
  it('requires a session and isolates data per user', async () => {
    const root = workspaceTmp('task-multi-');
    temps.push(root);
    const ctx = await makeApp({ env: { DATA_DIR: path.join(root, 'data') } });
    expect((await ctx.http.get('/api/task/bootstrap')).status).toBe(401);
    const a = await signUp(ctx);
    const b = await signUp(ctx);
    await ctx.http.post('/api/task/tasks').set(bearer(a.token)).send({ title: 'Punya A' });
    expect((await ctx.http.get('/api/task/bootstrap').set(bearer(a.token))).body.tasks).toHaveLength(1);
    expect((await ctx.http.get('/api/task/bootstrap').set(bearer(b.token))).body.tasks).toHaveLength(0);
    // tokens are per user: B neither sees nor can use A's token
    const set = await ctx.http.put('/api/task/settings').set(bearer(a.token)).send({ jira: { enabled: true, baseUrl: 'http://127.0.0.1:9', email: 'a@example.com', token: 'token-milik-a' } });
    expect(set.body.jira.hasToken).toBe(true);
    expect(JSON.stringify(set.body)).not.toContain('token-milik-a');
    expect((await ctx.http.get('/api/task/settings').set(bearer(b.token))).body.jira.hasToken).toBe(false);
    await ctx.http.put('/api/task/settings').set(bearer(b.token)).send({ jira: { baseUrl: 'http://127.0.0.1:9', email: 'b@example.com' } });
    const sync = await ctx.http.post('/api/task/jira/test').set(bearer(b.token)).send();
    expect(sync.status).toBe(400);
    expect(sync.body.error).toBe('Token Jira belum diisi di Pengaturan.');
    expect((await ctx.http.get('/api/task/bootstrap').set(bearer(a.token))).body.jira.configured).toBe(true);
    expect((await ctx.http.get('/api/task/bootstrap').set(bearer(b.token))).body.jira.configured).toBe(false);
  });
});
