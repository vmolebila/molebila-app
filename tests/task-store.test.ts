import { readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { TaskStore } from '../server/task/store.js';
import { DEFAULT_LIST_ID, STATUS_DONE, STATUS_TODO, validateLocalStatuses, validateTaskPatch, isDateString, addDays } from '../shared/task.js';

let dir: string;
beforeEach(() => {
  dir = workspaceTmp('task-store-');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const file = (n: string) => path.join(dir, n);

describe('shared validators', () => {
  const mk = () => 'x1';
  it('validates dates and date math', () => {
    expect(isDateString('2025-02-28')).toBe(true);
    expect(isDateString('2025-02-30')).toBe(false);
    expect(isDateString('25-01-01')).toBe(false);
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
  });
  it('requires a title on create, trims, ignores unknown fields', () => {
    expect(validateTaskPatch({}, 'create', mk).ok).toBe(false);
    expect(validateTaskPatch({ title: '   ' }, 'create', mk).ok).toBe(false);
    const v = validateTaskPatch({ title: '  A  ', evil: 1, labels: ['a', 'A', ' b '] }, 'create', mk);
    expect(v.ok && v.value).toEqual({ title: 'A', labels: ['a', 'b'] });
    expect(validateTaskPatch({ title: 'x'.repeat(301) }, 'create', mk).ok).toBe(false);
    expect(validateTaskPatch({ priority: 'urgent' }, 'patch', mk).ok).toBe(false);
    expect(validateTaskPatch({ dueDate: '2025-13-01' }, 'patch', mk).ok).toBe(false);
    expect(validateTaskPatch({ dueDate: null }, 'patch', mk)).toEqual({ ok: true, value: { dueDate: null } });
  });
  it('status list needs categories, unique names, a todo and a done', () => {
    const base = [{ name: 'A', category: 'todo' }, { name: 'B', category: 'done' }];
    expect(validateLocalStatuses(base, mk).ok).toBe(true);
    expect(validateLocalStatuses([{ name: 'A' }], mk).ok).toBe(false);
    expect(validateLocalStatuses([...base, { name: 'a', category: 'doing' }], mk).ok).toBe(false);
    expect(validateLocalStatuses([{ name: 'A', category: 'todo' }], mk).ok).toBe(false);
    expect(validateLocalStatuses([{ name: 'A', category: 'todo', color: 'red' }, { name: 'B', category: 'done' }], mk).ok).toBe(false);
  });
});

describe('TaskStore tasks', () => {
  it('starts with defaults and writes plain JSON files with 0600 mode', async () => {
    const s = new TaskStore(dir);
    const b = await s.bootstrap();
    expect(b.structure.lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID]);
    expect(b.statuses.map((x) => x.id)).toEqual([STATUS_TODO, 'st_doing', STATUS_DONE]);
    const t = await s.createTask({ title: 'Satu', priority: 'high', dueDate: '2025-05-01', labels: ['x'] });
    expect(t.statusId).toBe(STATUS_TODO);
    expect(t.listId).toBe(DEFAULT_LIST_ID);
    const doc = JSON.parse(readFileSync(file('tasks.json'), 'utf8'));
    expect(doc.schemaVersion).toBe(1);
    expect(doc.tasks).toHaveLength(1);
    expect(statSync(file('tasks.json')).mode & 0o777).toBe(0o600);
    expect(new TaskStore(dir).bootstrap()).resolves.toMatchObject({ tasks: [{ title: 'Satu' }] });
  });
  it('appends rank, patches fields, clears due date, archives', async () => {
    const s = new TaskStore(dir);
    const a = await s.createTask({ title: 'A' });
    const b = await s.createTask({ title: 'B' });
    expect(b.rank).toBeGreaterThan(a.rank);
    const u = await s.updateTask(a.id, { title: 'A2', dueDate: '2025-01-02', statusId: STATUS_DONE, checklist: [{ text: 'c1', done: true }] });
    expect(u).toMatchObject({ title: 'A2', dueDate: '2025-01-02', statusId: STATUS_DONE });
    expect(u.checklist[0].id).toBeTruthy();
    expect((await s.updateTask(a.id, { dueDate: null })).dueDate).toBeUndefined();
    const arch = await s.updateTask(a.id, { archived: true });
    expect(arch).toMatchObject({ archived: true, archivedBy: 'user' });
    expect((await s.updateTask(a.id, { archived: false })).archivedBy).toBeUndefined();
    await expect(s.updateTask(a.id, { statusId: 'nope' })).rejects.toMatchObject({ status: 400 });
    await expect(s.updateTask('missing', { title: 'x' })).rejects.toMatchObject({ status: 404 });
  });
  it('subtasks: one level, follow parent list, deleted with parent', async () => {
    const s = new TaskStore(dir);
    const p = await s.createTask({ title: 'P' });
    const c = await s.createTask({ title: 'C', parentId: p.id });
    await expect(s.createTask({ title: 'G', parentId: c.id })).rejects.toMatchObject({ status: 400 });
    await expect(s.updateTask(p.id, { parentId: c.id })).rejects.toMatchObject({ status: 400 });
    const st = await s.createStructure('lists', { projectId: 'p_default', name: 'L2' });
    const l2 = st.lists.find((l) => l.name === 'L2')!;
    await s.moveTask(p.id, { listId: l2.id });
    const boot = await s.bootstrap();
    expect(boot.tasks.find((t) => t.id === c.id)!.listId).toBe(l2.id);
    await expect(s.moveTask(c.id, { listId: DEFAULT_LIST_ID })).rejects.toMatchObject({ status: 400 });
    expect((await s.deleteTask(p.id)).deleted.sort()).toEqual([p.id, c.id].sort());
    expect((await s.bootstrap()).tasks).toHaveLength(0);
  });
  it('Jira tasks reject edits of Jira-managed fields (409) but accept local ones', async () => {
    const s = new TaskStore(dir);
    const t = await s.createTask({ title: 'J' });
    const doc = JSON.parse(readFileSync(file('tasks.json'), 'utf8'));
    doc.tasks[0].jira = { key: 'PRJ-1', url: 'http://x', projectKey: 'PRJ', projectName: 'P', summary: 'J', description: '', statusId: STATUS_TODO, labels: [], subtasks: [], lastSyncedAt: 'x' };
    writeFileSync(file('tasks.json'), JSON.stringify(doc));
    const s2 = new TaskStore(dir);
    await expect(s2.updateTask(t.id, { title: 'new' })).rejects.toMatchObject({ status: 409 });
    await expect(s2.updateTask(t.id, { priority: 'high' })).rejects.toMatchObject({ status: 409 });
    expect((await s2.updateTask(t.id, { labels: ['mine'], checklist: [{ text: 'a', done: false }] })).labels).toEqual(['mine']);
  });
  it('serializes concurrent writes without losing tasks', async () => {
    const s = new TaskStore(dir);
    await Promise.all(Array.from({ length: 25 }, (_, i) => s.createTask({ title: `T${i}` })));
    const ranks = (await new TaskStore(dir).bootstrap()).tasks.map((t) => t.rank);
    expect(ranks).toHaveLength(25);
    expect(new Set(ranks).size).toBe(25);
  });
});

describe('TaskStore comments', () => {
  it('adds, edits and deletes local comments; Jira comments are read-only', async () => {
    const s = new TaskStore(dir);
    const t = await s.createTask({ title: 'A' });
    const c = await s.addComment(t.id, ' halo ', 'usr_x');
    expect(c).toMatchObject({ body: 'halo', source: 'local', author: 'usr_x' });
    expect((await s.updateComment(t.id, c.id, 'baru')).body).toBe('baru');
    await expect(s.addComment(t.id, '  ')).rejects.toMatchObject({ status: 400 });
    const doc = JSON.parse(readFileSync(file('tasks.json'), 'utf8'));
    doc.tasks[0].comments.push({ id: 'cj', body: 'jira', createdAt: 'x', source: 'jira' });
    writeFileSync(file('tasks.json'), JSON.stringify(doc));
    const s2 = new TaskStore(dir);
    await expect(s2.updateComment(t.id, 'cj', 'x')).rejects.toMatchObject({ status: 409 });
    await expect(s2.deleteComment(t.id, 'cj')).rejects.toMatchObject({ status: 409 });
    await s2.deleteComment(t.id, c.id);
    expect((await s2.getTask(t.id)).comments.map((x) => x.id)).toEqual(['cj']);
  });
});

describe('TaskStore structure', () => {
  it('protects defaults; deleting a group moves its tasks to Inbox', async () => {
    const s = new TaskStore(dir);
    await expect(s.deleteStructure('projects', 'p_default')).rejects.toMatchObject({ status: 400 });
    await expect(s.deleteStructure('lists', DEFAULT_LIST_ID)).rejects.toMatchObject({ status: 400 });
    let st = await s.createStructure('projects', { name: 'Kerja' });
    const proj = st.projects.find((p) => p.name === 'Kerja')!;
    st = await s.createStructure('folders', { projectId: proj.id, name: 'Backend' });
    const folder = st.folders[0];
    st = await s.createStructure('lists', { projectId: proj.id, folderId: folder.id, name: 'Sprint' });
    const list = st.lists.find((l) => l.name === 'Sprint')!;
    expect(list.folderId).toBe(folder.id);
    const t = await s.createTask({ title: 'X', listId: list.id });
    const r = await s.deleteStructure('projects', proj.id);
    expect(r.moved).toBe(1);
    expect(r.structure.folders).toHaveLength(0);
    expect(r.structure.lists.map((l) => l.id)).toEqual([DEFAULT_LIST_ID]);
    expect((await s.getTask(t.id)).listId).toBe(DEFAULT_LIST_ID);
  });
  it('validates names and parents', async () => {
    const s = new TaskStore(dir);
    await expect(s.createStructure('projects', { name: ' ' })).rejects.toMatchObject({ status: 400 });
    await expect(s.createStructure('lists', { projectId: 'nope', name: 'x' })).rejects.toMatchObject({ status: 400 });
    await expect(s.createStructure('lists', { projectId: 'p_default', folderId: 'nope', name: 'x' })).rejects.toMatchObject({ status: 400 });
    const st = await s.updateStructure('lists', DEFAULT_LIST_ID, { name: 'Masuk' });
    expect(st.lists[0].name).toBe('Masuk');
  });
});

describe('TaskStore statuses and settings', () => {
  it('creates custom statuses, and deleting one in use needs a replacement', async () => {
    const s = new TaskStore(dir);
    const cur = (await s.bootstrap()).statuses;
    const next = [...cur, { name: 'Review', category: 'doing' }];
    const saved = await s.putStatuses(next, {});
    const review = saved.find((x) => x.name === 'Review')!;
    expect(review.source).toBe('local');
    const t = await s.createTask({ title: 'A', statusId: review.id });
    const without = saved.filter((x) => x.id !== review.id);
    await expect(s.putStatuses(without, {})).rejects.toMatchObject({ status: 409 });
    await expect(s.putStatuses(without, { [review.id]: 'ghost' })).rejects.toMatchObject({ status: 409 });
    await s.putStatuses(without, { [review.id]: 'st_doing' });
    expect((await s.getTask(t.id)).statusId).toBe('st_doing');
    expect((await s.bootstrap()).statuses.some((x) => x.id === review.id)).toBe(false);
  });
  it('saves settings with validation', async () => {
    const s = new TaskStore(dir);
    const v = await s.putSettings({ general: { defaultView: 'board' }, notifications: { dueSoonDays: 3, kinds: { overdue: false } } });
    expect(v.general.defaultView).toBe('board');
    expect(v.notifications.kinds.overdue).toBe(false);
    expect(v.notifications.kinds['due-soon']).toBe(true);
    await expect(s.putSettings({ notifications: { dueSoonDays: 15 } })).rejects.toMatchObject({ status: 400 });
    await expect(s.putSettings({ general: { defaultView: 'x' } })).rejects.toMatchObject({ status: 400 });
    await expect(s.putSettings({ general: { defaultListId: 'ghost' } })).rejects.toMatchObject({ status: 400 });
  });
});

describe('TaskStore file safety', () => {
  it('keeps a copy of a corrupt file and refuses to overwrite it', async () => {
    writeFileSync(file('tasks.json'), '{not json');
    const s = new TaskStore(dir);
    await expect(s.bootstrap()).rejects.toMatchObject({ status: 500 });
    expect(existsSync(file('tasks.json.corrupt.bak'))).toBe(true);
    expect(readFileSync(file('tasks.json'), 'utf8')).toBe('{not json');
    await expect(s.createTask({ title: 'x' })).rejects.toMatchObject({ status: 500 });
    expect(readFileSync(file('tasks.json'), 'utf8')).toBe('{not json');
  });
  it('rejects a newer schema version without touching the file', async () => {
    const text = JSON.stringify({ schemaVersion: 99, tasks: [] });
    writeFileSync(file('tasks.json'), text);
    const s = new TaskStore(dir);
    await expect(s.bootstrap()).rejects.toThrow(/newer version/);
    expect(readFileSync(file('tasks.json'), 'utf8')).toBe(text);
    expect(existsSync(file('tasks.json.corrupt.bak'))).toBe(false);
  });
});
