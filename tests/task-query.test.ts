import { describe, expect, it } from 'vitest';
import { applyQuery, boardColumns, columnOf, emptyQuery, filterOptions, groupTasks, rankBetween, resolveDrop, searchText, subtaskStats, type QueryContext } from '../shared/taskQuery.js';
import { defaultStatuses, type Status, type Task } from '../shared/task.js';

const structure = {
  projects: [{ id: 'p1', name: 'P', order: 0 }, { id: 'p2', name: 'Q', order: 1 }],
  folders: [{ id: 'f1', projectId: 'p1', name: 'F', order: 0 }],
  lists: [
    { id: 'l1', projectId: 'p1', folderId: 'f1', name: 'A', order: 0 },
    { id: 'l2', projectId: 'p1', name: 'B', order: 1 },
    { id: 'l3', projectId: 'p2', name: 'C', order: 0 },
  ],
};
const jiraStatuses: Status[] = [
  { id: 'jira:PRJ:1', name: 'Backlog', category: 'todo', source: 'jira', order: 0, projectKey: 'PRJ' },
  { id: 'jira:PRJ:3', name: 'Done', category: 'done', source: 'jira', order: 2, projectKey: 'PRJ' },
  { id: 'jira:PRJ:2', name: 'In Review', category: 'doing', source: 'jira', order: 1, projectKey: 'PRJ' },
];
const statuses = [...defaultStatuses(), ...jiraStatuses];
const ctx: QueryContext = { statuses, structure, today: '2025-05-10' };
let n = 0;
const T = (o: Partial<Task>): Task => ({
  id: `t${++n}`, title: `Task ${n}`, description: '', statusId: 'st_todo', priority: 'medium', labels: [], checklist: [], comments: [],
  listId: 'l1', rank: n * 10, archived: false, createdAt: `2025-01-0${(n % 9) + 1}`, updatedAt: '2025-01-01', ...o,
});
const jira = (key: string, o: Partial<Task> = {}, who?: string): Task =>
  T({ statusId: 'jira:PRJ:2', ...o, jira: { key, url: 'u', projectKey: 'PRJ', projectName: 'P', summary: key, description: 'jdesc', statusId: 'jira:PRJ:2', labels: ['jl'], subtasks: [], lastSyncedAt: 'x', ...(who ? { assignee: { accountId: who, displayName: who } } : {}) } });
const ids = (ts: Task[]) => ts.map((t) => t.title);

describe('applyQuery', () => {
  const tasks = [
    T({ title: 'Bayar listrik', dueDate: '2025-05-01', priority: 'high', labels: ['rumah'] }),
    T({ title: 'Deploy', dueDate: '2025-05-10', priority: 'highest', statusId: 'st_doing', listId: 'l2' }),
    T({ title: 'Baca buku', dueDate: '2025-05-14', priority: 'low', statusId: 'st_done', listId: 'l3' }),
    T({ title: 'Tanpa tanggal', priority: 'medium', archived: true }),
    jira('PRJ-7', { title: 'Fix login', dueDate: '2025-05-20' }, 'Budi'),
  ];
  it('searches title, description, key, labels (case-insensitive) and Jira text', () => {
    const q = (s: string) => ids(applyQuery(tasks, { ...emptyQuery(), search: s }, ctx));
    expect(q('LISTRIK')).toEqual(['Bayar listrik']);
    expect(q('rumah')).toEqual(['Bayar listrik']);
    expect(q('prj-7')).toEqual(['Fix login']);
    expect(q('jdesc')).toEqual(['Fix login']);
    expect(q('tanpa')).toEqual([]);
    expect(searchText(tasks[4])).toContain('jl');
  });
  it('hides archived by default and can show or isolate them', () => {
    expect(applyQuery(tasks, emptyQuery(), ctx)).toHaveLength(4);
    expect(applyQuery(tasks, { ...emptyQuery(), archived: 'show' }, ctx)).toHaveLength(5);
    expect(ids(applyQuery(tasks, { ...emptyQuery(), archived: 'only' }, ctx))).toEqual(['Tanpa tanggal']);
  });
  it('AND across filters, OR inside one filter', () => {
    const f = (o: object) => ids(applyQuery(tasks, { ...emptyQuery(), ...o }, ctx));
    expect(f({ priorities: ['high', 'highest'] })).toEqual(['Bayar listrik', 'Deploy']);
    expect(f({ priorities: ['high', 'highest'], categories: ['doing'] })).toEqual(['Deploy']);
    expect(f({ categories: ['done'] })).toEqual(['Baca buku']);
    expect(f({ source: 'jira' })).toEqual(['Fix login']);
    expect(f({ source: 'local' })).toHaveLength(3);
    expect(f({ assignees: ['Budi'] })).toEqual(['Fix login']);
    expect(f({ assignees: ['Tanpa assignee'] })).toHaveLength(3);
    expect(f({ labels: ['RUMAH', 'jl'] })).toEqual(['Bayar listrik', 'Fix login']);
    expect(f({ statusIds: ['st_doing'] })).toEqual(['Deploy']);
  });
  it('due filters: overdue ignores done tasks; week includes today', () => {
    const f = (due: string) => ids(applyQuery(tasks, { ...emptyQuery(), due: due as never }, ctx));
    expect(f('overdue')).toEqual(['Bayar listrik']);
    expect(f('today')).toEqual(['Deploy']);
    expect(f('week')).toEqual(['Deploy', 'Baca buku']);
    expect(f('none')).toEqual([]);
  });
  it('filters by sidebar place (project, folder, list)', () => {
    const f = (place: never) => ids(applyQuery(tasks, { ...emptyQuery(), place }, ctx));
    expect(f({ kind: 'list', id: 'l2' } as never)).toEqual(['Deploy']);
    expect(f({ kind: 'folder', id: 'f1' } as never)).toEqual(['Bayar listrik', 'Fix login']);
    expect(f({ kind: 'project', id: 'p2' } as never)).toEqual(['Baca buku']);
  });
  it('sorts with ties broken by rank then created; no-due always last', () => {
    const f = (key: never, dir: 'asc' | 'desc') => ids(applyQuery(tasks, { ...emptyQuery(), archived: 'show', sort: { key, dir } }, ctx));
    expect(f('priority' as never, 'desc').slice(0, 2)).toEqual(['Deploy', 'Bayar listrik']);
    expect(f('due' as never, 'asc').at(-1)).toBe('Tanpa tanggal');
    expect(f('due' as never, 'desc').at(-1)).toBe('Tanpa tanggal');
    expect(f('due' as never, 'desc')[0]).toBe('Fix login');
    expect(f('title' as never, 'asc')[0]).toBe('Baca buku');
    const a = T({ title: 'x1', priority: 'low', rank: 5 });
    const b = T({ title: 'x2', priority: 'low', rank: 1 });
    expect(ids(applyQuery([a, b], { ...emptyQuery(), sort: { key: 'priority', dir: 'asc' } }, ctx))).toEqual(['x2', 'x1']);
  });
});

describe('groupTasks', () => {
  const tasks = [
    T({ title: 'a', priority: 'low', labels: ['x', 'y'], dueDate: '2025-05-01' }),
    T({ title: 'b', priority: 'highest', statusId: 'st_doing', dueDate: '2025-05-12' }),
    jira('PRJ-1', { title: 'c' }, 'Budi'),
  ];
  it('groups with meaningful order', () => {
    expect(groupTasks(tasks, 'priority', ctx).map((g) => g.key)).toEqual(['highest', 'medium', 'low']);
    expect(groupTasks(tasks, 'assignee', ctx).map((g) => g.key)).toEqual(['Budi', 'Tanpa assignee']);
    expect(groupTasks(tasks, 'status', ctx).map((g) => g.key)).toEqual(['st_todo', 'st_doing', 'jira:PRJ:2']);
    expect(groupTasks(tasks, 'due', ctx).map((g) => g.label)).toEqual(['Terlambat', '7 hari ke depan', 'Tanpa tanggal']);
    expect(groupTasks(tasks, 'none', ctx)).toHaveLength(1);
  });
  it('a task with several labels appears in each; no label goes last', () => {
    const g = groupTasks(tasks, 'label', ctx);
    expect(g.map((x) => x.label)).toEqual(['jl', 'x', 'y', 'Tanpa label']);
    expect(g.find((x) => x.label === 'x')!.tasks).toHaveLength(1);
  });
  it('lists filter options and subtask stats', () => {
    expect(filterOptions(tasks)).toEqual({ assignees: ['Budi', 'Tanpa assignee'], labels: ['jl', 'x', 'y'] });
    const p = T({});
    const kids = [T({ parentId: p.id, statusId: 'st_done' }), T({ parentId: p.id })];
    expect(subtaskStats(p, [p, ...kids], statuses)).toEqual({ done: 1, total: 2 });
  });
});

describe('board', () => {
  it('builds columns per scope', () => {
    expect(boardColumns({ kind: 'local' }, statuses).map((c) => c.name)).toEqual(['To Do', 'Doing', 'Done']);
    expect(boardColumns({ kind: 'jira', projectKey: 'PRJ' }, statuses).map((c) => c.name)).toEqual(['Backlog', 'In Review', 'Done']);
    expect(boardColumns({ kind: 'all' }, statuses).map((c) => c.id)).toEqual(['cat:todo', 'cat:doing', 'cat:done']);
  });
  it('maps tasks to columns by status or category', () => {
    expect(columnOf(jira('PRJ-1'), { kind: 'all' }, statuses)).toBe('cat:doing');
    expect(columnOf(T({ statusId: 'st_done' }), { kind: 'local' }, statuses)).toBe('st_done');
  });
  it('drop rules: local changes status, Jira cards are rejected across columns', () => {
    const local = T({});
    const cols = boardColumns({ kind: 'local' }, statuses);
    expect(resolveDrop(local, cols[1], { kind: 'local' }, statuses)).toEqual({ statusId: 'st_doing' });
    expect(resolveDrop(local, cols[0], { kind: 'local' }, statuses)).toEqual({});
    const all = boardColumns({ kind: 'all' }, statuses);
    expect(resolveDrop(local, all[2], { kind: 'all' }, statuses)).toEqual({ statusId: 'st_done' });
    const j = jira('PRJ-1');
    expect(resolveDrop(j, all[2], { kind: 'all' }, statuses).rejected).toMatch(/Jira/);
    expect(resolveDrop(j, all[1], { kind: 'all' }, statuses)).toEqual({});
    const jc = boardColumns({ kind: 'jira', projectKey: 'PRJ' }, statuses);
    expect(resolveDrop(j, jc[0], { kind: 'jira', projectKey: 'PRJ' }, statuses).rejected).toBeTruthy();
  });
  it('a custom local status in "all" scope: dropping into its category uses first local status of it', () => {
    const custom = [...statuses, { id: 'st_rev', name: 'Review', category: 'doing' as const, source: 'local' as const, order: 5 }];
    const t = T({ statusId: 'st_rev' });
    expect(resolveDrop(t, boardColumns({ kind: 'all' }, custom)[1], { kind: 'all' }, custom)).toEqual({});
  });
  it('ranks: midpoint, ends, and null when the gap is below 1', () => {
    expect(rankBetween(undefined, undefined)).toBe(1024);
    expect(rankBetween(1024, undefined)).toBe(2048);
    expect(rankBetween(undefined, 1024)).toBe(0);
    expect(rankBetween(1024, 2048)).toBe(1536);
    expect(rankBetween(1, 1.5)).toBeNull();
  });
});
