/** CSV export of tasks (R14). RFC 4180, UTF-8 BOM, spreadsheet formula guard. */
import { allLabels, assigneeOf, checklistStats, subtaskStats } from './taskQuery.js';
import { isDone, statusById, type Status, type Structure, type Task } from './task.js';

export const CSV_COLUMNS = [
  'id',
  'key',
  'title',
  'description',
  'source',
  'status',
  'category',
  'priority',
  'assignee',
  'due_date',
  'labels',
  'project',
  'folder',
  'list',
  'subtasks_done',
  'subtasks_total',
  'checklist_done',
  'checklist_total',
  'jira_url',
  'pr_links',
  'created_at',
  'updated_at',
  'archived',
] as const;

/** A text cell that starts with one of these is read as a formula by spreadsheets. */
export function guardFormula(v: string): string {
  return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

export function csvCell(v: string): string {
  const g = guardFormula(v);
  return /[",\r\n]/.test(g) ? `"${g.replace(/"/g, '""')}"` : g;
}

export interface CsvContext {
  statuses: Status[];
  structure: Structure;
  /** Every task (not only the exported ones), so subtask counts stay correct. */
  allTasks: Task[];
}

export function taskToRow(t: Task, ctx: CsvContext): string[] {
  const list = ctx.structure.lists.find((l) => l.id === t.listId);
  const folder = list?.folderId ? ctx.structure.folders.find((f) => f.id === list.folderId) : undefined;
  const project = ctx.structure.projects.find((p) => p.id === list?.projectId);
  const st = statusById(ctx.statuses, t.statusId);
  const sub = subtaskStats(t, ctx.allTasks, ctx.statuses);
  const chk = checklistStats(t);
  return [
    t.id,
    t.jira?.key ?? '',
    t.title,
    t.jira?.description || t.description,
    t.jira ? 'jira' : 'local',
    st?.name ?? '',
    st?.category ?? (isDone(t, ctx.statuses) ? 'done' : ''),
    t.jira?.priorityName ?? t.priority,
    assigneeOf(t) ?? '',
    t.dueDate ?? '',
    allLabels(t).join(';'),
    project?.name ?? '',
    folder?.name ?? '',
    list?.name ?? '',
    String(sub.done),
    String(sub.total),
    String(chk.done),
    String(chk.total),
    t.jira?.url ?? '',
    (t.bitbucket?.prs ?? []).map((p) => p.url).join(' '),
    t.createdAt,
    t.updatedAt,
    String(t.archived),
  ];
}

export function buildCsv(tasks: Task[], ctx: CsvContext): string {
  const lines = [CSV_COLUMNS.join(','), ...tasks.map((t) => taskToRow(t, ctx).map(csvCell).join(','))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function csvFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `task-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.csv`;
}
