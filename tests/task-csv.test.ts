import { describe, expect, it } from 'vitest';
import { CSV_COLUMNS, buildCsv, csvCell, csvFileName, guardFormula } from '../shared/taskCsv.js';
import { defaultStatuses, type Structure, type Task } from '../shared/task.js';

const structure: Structure = {
  projects: [{ id: 'p1', name: 'Kerja', order: 0 }],
  folders: [{ id: 'f1', projectId: 'p1', name: 'BE', order: 0 }],
  lists: [{ id: 'l1', projectId: 'p1', folderId: 'f1', name: 'Sprint', order: 0 }],
};
const task = (o: Partial<Task>): Task => ({
  id: 't1', title: 'T', description: '', statusId: 'st_todo', priority: 'high', labels: [], checklist: [], comments: [{ id: 'c', body: 'RAHASIA', createdAt: 'x', source: 'local' }],
  listId: 'l1', rank: 1, archived: false, createdAt: '2025-01-01T00:00:00Z', updatedAt: '2025-01-02T00:00:00Z', ...o,
});
const ctx = (tasks: Task[]) => ({ statuses: defaultStatuses(), structure, allTasks: tasks });

describe('CSV', () => {
  it('guards formulas and quotes per RFC 4180', () => {
    expect(guardFormula('=SUM(A1)')).toBe("'=SUM(A1)");
    for (const c of ['+1', '-1', '@x', '\tx', '\rx']) expect(guardFormula(c).startsWith("'")).toBe(true);
    expect(guardFormula('aman')).toBe('aman');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('l1\nl2')).toBe('"l1\nl2"');
  });
  it('writes BOM, CRLF, fixed header and one row per task', () => {
    const tasks = [
      task({ id: 'a', title: '=cmd|calc', labels: ['x', 'y'], dueDate: '2025-06-01', checklist: [{ id: '1', text: 'a', done: true }, { id: '2', text: 'b', done: false }] }),
      task({ id: 'b', title: 'Judul, koma', parentId: 'a' }),
    ];
    const csv = buildCsv(tasks, ctx(tasks));
    expect(csv.startsWith('\uFEFF' + CSV_COLUMNS.join(','))).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("'=cmd|calc");
    expect(lines[1]).toContain('x;y');
    expect(lines[1]).toContain('Kerja,BE,Sprint,0,1,1,2');
    expect(lines[2]).toContain('"Judul, koma"');
  });
  it('never exports comments, and counts jira subtasks and PR links', () => {
    const t = task({
      id: 'j', title: 'J', statusId: 'st_doing',
      jira: { key: 'PRJ-1', url: 'https://x.atlassian.net/browse/PRJ-1', projectKey: 'PRJ', projectName: 'P', summary: 'J', description: 'desc', statusId: 'st_doing', priorityName: 'Highest', assignee: { accountId: 'a', displayName: 'Budi' }, labels: ['jl'], subtasks: [{ key: 'PRJ-2', summary: 's', statusName: 'Done', category: 'done' }], lastSyncedAt: 'x' },
      bitbucket: { prs: [{ id: 1, repo: 'r', title: 't', state: 'OPEN', reviewers: [], sourceBranch: 'a', destinationBranch: 'b', updatedAt: 'x', url: 'https://bb/pr/1', commits: [] }], branches: [], lastSyncedAt: 'x' },
    });
    const csv = buildCsv([t], ctx([t]));
    expect(csv).not.toContain('RAHASIA');
    expect(csv).toContain('PRJ-1');
    expect(csv).toContain('Budi');
    expect(csv).toContain('Highest');
    expect(csv).toContain('https://bb/pr/1');
    expect(csv).toContain(',jira,Doing,doing,');
  });
  it('names the file with local date and time', () => {
    expect(csvFileName(new Date(2025, 0, 5, 9, 7))).toBe('task-20250105-0907.csv');
  });
});
