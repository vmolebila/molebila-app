import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { TaskStore } from '../server/task/store.js';
import { computeReminders } from '../server/task/reminders.js';
import { STATUS_DONE, defaultStatuses, defaultTaskSettings, type Task } from '../shared/task.js';

let dir: string;
beforeEach(() => {
  dir = workspaceTmp('task-rem-');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const base = (o: Partial<Task>): Task => ({
  id: 't1', title: 'T', description: '', statusId: 'st_todo', priority: 'medium', labels: [], checklist: [], comments: [],
  listId: 'l_inbox', rank: 1, archived: false, createdAt: 'a', updatedAt: 'a', ...o,
});

describe('computeReminders', () => {
  const st = defaultStatuses();
  const set = defaultTaskSettings();
  it('overdue, due-soon window, and nothing for far dates', () => {
    const r = computeReminders(
      [base({ id: 'a', dueDate: '2025-05-09' }), base({ id: 'b', dueDate: '2025-05-10' }), base({ id: 'c', dueDate: '2025-05-11' }), base({ id: 'd', dueDate: '2025-05-12' })],
      st, '2025-05-10', set);
    expect(r.map((x) => `${x.kind}:${x.taskId}`)).toEqual(['overdue:a', 'due-soon:b', 'due-soon:c']);
  });
  it('skips done, archived and tasks without due date; honors toggles and window', () => {
    const tasks = [base({ id: 'a', dueDate: '2025-05-01', statusId: STATUS_DONE }), base({ id: 'b', dueDate: '2025-05-01', archived: true }), base({ id: 'c' })];
    expect(computeReminders(tasks, st, '2025-05-10', set)).toEqual([]);
    const off = defaultTaskSettings();
    off.notifications.kinds.overdue = false;
    expect(computeReminders([base({ dueDate: '2025-05-01' })], st, '2025-05-10', off)).toEqual([]);
    const zero = defaultTaskSettings();
    zero.notifications.dueSoonDays = 0;
    expect(computeReminders([base({ dueDate: '2025-05-11' })], st, '2025-05-10', zero)).toEqual([]);
    expect(computeReminders([base({ dueDate: '2025-05-10' })], st, '2025-05-10', zero)).toHaveLength(1);
  });
  it('uses the status category, not its name (custom done status)', () => {
    const custom = [...st, { id: 'st_x', name: 'Selesai!', category: 'done' as const, source: 'local' as const, order: 9 }];
    expect(computeReminders([base({ statusId: 'st_x', dueDate: '2025-05-01' })], custom, '2025-05-10', set)).toEqual([]);
  });
});

describe('TaskStore reminders and notifications', () => {
  it('is idempotent, re-notifies on due-date change, and supports read/clear', async () => {
    const s = new TaskStore(dir);
    const t = await s.createTask({ title: 'A', dueDate: '2025-05-01' });
    expect(await s.checkReminders('2025-05-10')).toMatchObject({ added: 1, unread: 1 });
    expect(await s.checkReminders('2025-05-10')).toMatchObject({ added: 0, unread: 1 });
    expect(await s.checkReminders('2025-05-11')).toMatchObject({ added: 0 });
    await s.updateTask(t.id, { dueDate: '2025-05-05' });
    expect((await s.checkReminders('2025-05-11')).added).toBe(1);
    const list = await s.listNotifications();
    expect(list.items).toHaveLength(2);
    expect(await s.markRead([list.items[0].id])).toBe(1);
    expect(await s.markRead('all')).toBe(0);
    await s.clearNotifications();
    expect((await s.listNotifications()).items).toEqual([]);
    await expect(s.checkReminders('bad')).rejects.toMatchObject({ status: 400 });
  });
  it('done tasks make no new notifications and the list is capped at 200', async () => {
    const s = new TaskStore(dir);
    const t = await s.createTask({ title: 'A', dueDate: '2025-05-01', statusId: STATUS_DONE });
    expect((await s.checkReminders('2025-05-10')).added).toBe(0);
    expect(t.id).toBeTruthy();
    const many = Array.from({ length: 230 }, (_, i) => ({ key: `k${i}`, kind: 'jira-status' as const, title: 't', message: `m${i}` }));
    await s.addNotifications(many);
    expect((await s.listNotifications()).unread).toBe(200);
    expect(await s.addNotifications([{ key: 'k229', kind: 'jira-status', title: 't', message: 'dup' }])).toBe(0);
  });
});
