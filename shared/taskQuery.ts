/** Pure filter / sort / search / group-by / board helpers. Run in the browser and in tests (R6, R7). */
import {
  LIMITS,
  PRIORITY_LABEL,
  PRIORITY_WEIGHT,
  addDays,
  firstStatusOf,
  isDone,
  statusById,
  type Category,
  type Priority,
  type Status,
  type Structure,
  type Task,
} from './task.js';
import { DEFAULT_ACTIVITY_KINDS, hitsInRange, type ActivityHit, type ActivityKind } from './taskActivityDates.js';
import { resolvePeriod, type DateRange, type PeriodSpec } from './taskPeriod.js';

export type SortKey = 'due' | 'priority' | 'created' | 'updated' | 'title' | 'rank';
export type GroupBy = 'none' | 'status' | 'priority' | 'assignee' | 'list' | 'label' | 'due';
export type DueFilter = 'any' | 'overdue' | 'today' | 'week' | 'none';
export type Place = { kind: 'project' | 'folder' | 'list'; id: string } | null;

export interface TaskQuery {
  search: string;
  statusIds: string[];
  categories: Category[];
  priorities: Priority[];
  assignees: string[];
  labels: string[];
  source: 'all' | 'local' | 'jira';
  due: DueFilter;
  archived: 'hide' | 'show' | 'only';
  place: Place;
  /** Only tasks with activity in this period. `null` = no period filter. */
  period: PeriodSpec | null;
  /** Which kinds of activity count for `period`. */
  periodKinds: ActivityKind[];
  sort: { key: SortKey; dir: 'asc' | 'desc' };
}

export const emptyQuery = (): TaskQuery => ({
  search: '',
  statusIds: [],
  categories: [],
  priorities: [],
  assignees: [],
  labels: [],
  source: 'all',
  due: 'any',
  archived: 'hide',
  place: null,
  period: null,
  periodKinds: [...DEFAULT_ACTIVITY_KINDS],
  sort: { key: 'rank', dir: 'asc' },
});

export interface QueryContext {
  statuses: Status[];
  structure: Structure;
  /** Local date, `YYYY-MM-DD`. */
  today: string;
  /** Day of the month a report period starts on (default 1). */
  periodStartDay?: number;
}

export const NO_ASSIGNEE = 'Tanpa assignee';
export const NO_LABEL = 'Tanpa label';

export const assigneeOf = (t: Task): string | undefined => t.jira?.assignee?.displayName;
export const allLabels = (t: Task): string[] => [...t.labels, ...(t.jira?.labels ?? [])];

export function searchText(t: Task): string {
  return [t.title, t.description, t.jira?.key, t.jira?.summary, t.jira?.description, ...allLabels(t)].filter(Boolean).join('\n').toLowerCase();
}

/** Ids of the lists inside a sidebar selection. */
export function listsInPlace(place: Place, structure: Structure): Set<string> | null {
  if (!place) return null;
  if (place.kind === 'list') return new Set([place.id]);
  if (place.kind === 'folder') return new Set(structure.lists.filter((l) => l.folderId === place.id).map((l) => l.id));
  return new Set(structure.lists.filter((l) => l.projectId === place.id).map((l) => l.id));
}

export function dueBucket(t: Task, statuses: Status[], today: string): 'overdue' | 'today' | 'week' | 'later' | 'past' | 'none' {
  if (!t.dueDate) return 'none';
  if (t.dueDate < today && !isDone(t, statuses)) return 'overdue';
  if (t.dueDate === today) return 'today';
  if (t.dueDate > today && t.dueDate <= addDays(today, 7)) return 'week';
  return t.dueDate < today ? 'past' : 'later';
}

/** The date range of the period filter, or `null` when there is none. */
export function periodRange(q: Pick<TaskQuery, 'period'>, ctx: Pick<QueryContext, 'today' | 'periodStartDay'>): DateRange | null {
  return q.period ? resolvePeriod(q.period, ctx.today, ctx.periodStartDay ?? 1) : null;
}

/** What each task did inside the period (empty map without a period filter). Used to show why a task is listed. */
export function periodHits(tasks: Task[], q: Pick<TaskQuery, 'period' | 'periodKinds'>, ctx: Pick<QueryContext, 'today' | 'periodStartDay'>): Map<string, ActivityHit[]> {
  const range = periodRange(q, ctx);
  const out = new Map<string, ActivityHit[]>();
  if (!range) return out;
  for (const t of tasks) {
    const h = hitsInRange(t, range, q.periodKinds);
    if (h.length) out.set(t.id, h);
  }
  return out;
}

export function matchesQuery(t: Task, q: TaskQuery, ctx: QueryContext, lists: Set<string> | null, needle: string, range: DateRange | null = null): boolean {
  if (q.archived === 'hide' && t.archived) return false;
  if (q.archived === 'only' && !t.archived) return false;
  if (lists && !lists.has(t.listId)) return false;
  if (range && hitsInRange(t, range, q.periodKinds).length === 0) return false;
  if (q.source === 'local' && t.jira) return false;
  if (q.source === 'jira' && !t.jira) return false;
  if (q.statusIds.length && !q.statusIds.includes(t.statusId)) return false;
  if (q.categories.length) {
    const c = statusById(ctx.statuses, t.statusId)?.category;
    if (!c || !q.categories.includes(c)) return false;
  }
  if (q.priorities.length && !q.priorities.includes(t.priority)) return false;
  if (q.assignees.length) {
    const a = assigneeOf(t) ?? NO_ASSIGNEE;
    if (!q.assignees.includes(a)) return false;
  }
  if (q.labels.length) {
    const have = new Set(allLabels(t).map((l) => l.toLowerCase()));
    if (!q.labels.some((l) => have.has(l.toLowerCase()))) return false;
  }
  if (q.due !== 'any') {
    const b = dueBucket(t, ctx.statuses, ctx.today);
    if (q.due === 'none' && b !== 'none') return false;
    if (q.due === 'overdue' && b !== 'overdue') return false;
    if (q.due === 'today' && b !== 'today') return false;
    if (q.due === 'week' && b !== 'today' && b !== 'week') return false;
  }
  if (needle && !searchText(t).includes(needle)) return false;
  return true;
}

const cmpStr = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

export function compareTasks(a: Task, b: Task, sort: TaskQuery['sort']): number {
  const sign = sort.dir === 'asc' ? 1 : -1;
  let c = 0;
  switch (sort.key) {
    case 'due':
      // Tasks without a due date always go last, in both directions.
      if (!a.dueDate && !b.dueDate) c = 0;
      else if (!a.dueDate) return 1;
      else if (!b.dueDate) return -1;
      else c = (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0) * sign;
      break;
    case 'priority':
      c = (PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]) * sign;
      break;
    case 'created':
      c = cmpStr(a.createdAt, b.createdAt) * sign;
      break;
    case 'updated':
      c = cmpStr(a.updatedAt, b.updatedAt) * sign;
      break;
    case 'title':
      c = cmpStr(a.title, b.title) * sign;
      break;
    case 'rank':
      c = (a.rank - b.rank) * sign;
      break;
  }
  if (c) return c;
  // Ties: rank, then creation time (R7.3).
  return a.rank - b.rank || cmpStr(a.createdAt, b.createdAt);
}

export function applyQuery(tasks: Task[], q: TaskQuery, ctx: QueryContext): Task[] {
  const lists = listsInPlace(q.place, ctx.structure);
  const needle = q.search.trim().toLowerCase();
  const range = periodRange(q, ctx);
  return tasks.filter((t) => matchesQuery(t, q, ctx, lists, needle, range)).sort((a, b) => compareTasks(a, b, q.sort));
}

export interface TaskGroup {
  key: string;
  label: string;
  tasks: Task[];
}

const DUE_GROUPS: [string, string][] = [
  ['overdue', 'Terlambat'],
  ['today', 'Hari ini'],
  ['week', '7 hari ke depan'],
  ['later', 'Nanti'],
  ['past', 'Lewat (sudah selesai)'],
  ['none', 'Tanpa tanggal'],
];

/** Splits an already filtered and sorted list. Order of groups is stable and meaningful. */
export function groupTasks(tasks: Task[], by: GroupBy, ctx: QueryContext): TaskGroup[] {
  if (by === 'none') return [{ key: 'all', label: 'Semua task', tasks }];
  const map = new Map<string, TaskGroup>();
  const put = (key: string, label: string, t: Task) => {
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, label, tasks: [] }));
    g.tasks.push(t);
  };
  for (const t of tasks) {
    switch (by) {
      case 'status': {
        const s = statusById(ctx.statuses, t.statusId);
        put(t.statusId, s?.name ?? 'Tanpa status', t);
        break;
      }
      case 'priority':
        put(t.priority, PRIORITY_LABEL[t.priority], t);
        break;
      case 'assignee':
        put(assigneeOf(t) ?? NO_ASSIGNEE, assigneeOf(t) ?? NO_ASSIGNEE, t);
        break;
      case 'list': {
        const l = ctx.structure.lists.find((x) => x.id === t.listId);
        put(t.listId, l?.name ?? 'Tanpa list', t);
        break;
      }
      case 'label': {
        const ls = allLabels(t);
        if (!ls.length) put(NO_LABEL, NO_LABEL, t);
        for (const l of ls) put(l.toLowerCase(), l, t);
        break;
      }
      case 'due': {
        const b = dueBucket(t, ctx.statuses, ctx.today);
        put(b, DUE_GROUPS.find(([k]) => k === b)![1], t);
        break;
      }
    }
  }
  const groups = [...map.values()];
  const rank = (g: TaskGroup): number => {
    switch (by) {
      case 'status': return ctx.statuses.find((s) => s.id === g.key)?.order ?? 999;
      case 'priority': return -PRIORITY_WEIGHT[g.key as Priority];
      case 'list': return ctx.structure.lists.find((l) => l.id === g.key)?.order ?? 999;
      case 'due': return DUE_GROUPS.findIndex(([k]) => k === g.key);
      default: return 0;
    }
  };
  groups.sort((a, b) => {
    if (by === 'assignee') return a.key === NO_ASSIGNEE ? 1 : b.key === NO_ASSIGNEE ? -1 : cmpStr(a.label, b.label);
    if (by === 'label') return a.key === NO_LABEL ? 1 : b.key === NO_LABEL ? -1 : cmpStr(a.label, b.label);
    return rank(a) - rank(b);
  });
  return groups;
}

/** Values offered in filter menus. */
export function filterOptions(tasks: Task[]): { assignees: string[]; labels: string[] } {
  const as = new Set<string>();
  const ls = new Map<string, string>();
  let none = false;
  for (const t of tasks) {
    const a = assigneeOf(t);
    if (a) as.add(a);
    else none = true;
    for (const l of allLabels(t)) if (!ls.has(l.toLowerCase())) ls.set(l.toLowerCase(), l);
  }
  const assignees = [...as].sort(cmpStr);
  if (none) assignees.push(NO_ASSIGNEE);
  return { assignees, labels: [...ls.values()].sort(cmpStr) };
}

export function subtaskStats(task: Task, all: Task[], statuses: Status[]): { done: number; total: number } {
  const kids = all.filter((t) => t.parentId === task.id);
  const jira = task.jira?.subtasks ?? [];
  return {
    total: kids.length + jira.length,
    done: kids.filter((k) => isDone(k, statuses)).length + jira.filter((s) => s.category === 'done').length,
  };
}

export const checklistStats = (t: Task): { done: number; total: number } => ({ done: t.checklist.filter((c) => c.done).length, total: t.checklist.length });

/* ---------- kanban ---------- */

export type BoardScope = { kind: 'local' } | { kind: 'jira'; projectKey: string } | { kind: 'all' };

export interface BoardColumn {
  id: string;
  name: string;
  category: Category;
  /** Present for status columns, absent for category columns. */
  statusId?: string;
  color?: string;
}

const CAT_COLUMNS: BoardColumn[] = [
  { id: 'cat:todo', name: 'To Do', category: 'todo', color: '#94a3b8' },
  { id: 'cat:doing', name: 'Doing', category: 'doing', color: '#22d3ee' },
  { id: 'cat:done', name: 'Done', category: 'done', color: '#34d399' },
];
const CAT_ORDER: Record<Category, number> = { todo: 0, doing: 1, done: 2 };

export function boardColumns(scope: BoardScope, statuses: Status[]): BoardColumn[] {
  if (scope.kind === 'all') return CAT_COLUMNS;
  const pool =
    scope.kind === 'local'
      ? statuses.filter((s) => s.source === 'local').sort((a, b) => a.order - b.order)
      : statuses.filter((s) => s.source === 'jira' && s.projectKey === scope.projectKey).sort((a, b) => CAT_ORDER[a.category] - CAT_ORDER[b.category] || a.order - b.order);
  return pool.map((s) => ({ id: s.id, name: s.name, category: s.category, statusId: s.id, color: s.color }));
}

/** Whether a task belongs on the board of this scope. */
export function inScope(t: Task, scope: BoardScope): boolean {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'local') return !t.jira;
  return t.jira?.projectKey === scope.projectKey;
}

export function columnOf(t: Task, scope: BoardScope, statuses: Status[]): string | undefined {
  if (scope.kind === 'all') {
    const c = statusById(statuses, t.statusId)?.category;
    return c ? `cat:${c}` : undefined;
  }
  return t.statusId;
}

export interface DropResult {
  /** New status for the task, when the drop changes it. */
  statusId?: string;
  rejected?: string;
}

/** What dropping `task` onto `column` means (R6.3). */
export function resolveDrop(task: Task, column: BoardColumn, scope: BoardScope, statuses: Status[]): DropResult {
  const current = columnOf(task, scope, statuses);
  if (task.jira) {
    if (current === column.id) return {};
    return { rejected: 'Status task Jira tidak bisa diubah dari sini.' };
  }
  if (column.statusId) return column.statusId === task.statusId ? {} : { statusId: column.statusId };
  const target = firstStatusOf(statuses, column.category);
  if (!target) return { rejected: 'Tidak ada status untuk kolom ini.' };
  const cur = statusById(statuses, task.statusId);
  if (cur?.category === column.category) return {};
  return { statusId: target.id };
}

/**
 * Rank for a card dropped between `prev` and `next` (ranks of its neighbours).
 * Returns `null` when the gap is below 1 and the list must be renumbered first.
 */
export function rankBetween(prev: number | undefined, next: number | undefined): number | null {
  if (prev === undefined && next === undefined) return LIMITS.rankStep;
  if (prev === undefined) return (next as number) - LIMITS.rankStep;
  if (next === undefined) return prev + LIMITS.rankStep;
  if (next - prev < 1) return null;
  return prev + (next - prev) / 2;
}
