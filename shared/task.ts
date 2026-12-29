/** Task menu: shared types, limits, validators and small helpers (no Node or DOM APIs). */
import { SLUG_SEGMENT_RE, checkBaseUrl } from './taskNet.js';

export type Category = 'todo' | 'doing' | 'done';
export const CATEGORIES: readonly Category[] = ['todo', 'doing', 'done'];
export const CATEGORY_LABEL: Record<Category, string> = { todo: 'To Do', doing: 'Doing', done: 'Done' };

export const PRIORITIES = ['lowest', 'low', 'medium', 'high', 'highest'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = {
  lowest: 'Terendah',
  low: 'Rendah',
  medium: 'Sedang',
  high: 'Tinggi',
  highest: 'Tertinggi',
};
/** Higher number = more urgent (used for sorting). */
export const PRIORITY_WEIGHT: Record<Priority, number> = { lowest: 1, low: 2, medium: 3, high: 4, highest: 5 };

export const LIMITS = {
  title: 300,
  description: 20_000,
  label: 40,
  labels: 20,
  checklistItems: 200,
  checklistText: 300,
  comment: 5_000,
  name: 80,
  notifications: 200,
  rankStep: 1024,
} as const;

export const DEFAULT_PROJECT_ID = 'p_default';
export const DEFAULT_LIST_ID = 'l_inbox';
export const STATUS_TODO = 'st_todo';
export const STATUS_DOING = 'st_doing';
export const STATUS_DONE = 'st_done';

export interface Status {
  id: string;
  name: string;
  category: Category;
  source: 'local' | 'jira';
  color?: string;
  order: number;
  projectKey?: string;
}

export interface ChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface TaskComment {
  id: string;
  body: string;
  createdAt: string;
  source: 'local' | 'jira';
  author?: string;
}

export interface JiraSnapshot {
  key: string;
  url: string;
  projectKey: string;
  projectName: string;
  summary: string;
  description: string;
  statusId: string;
  priorityName?: string;
  assignee?: { accountId: string; displayName: string; avatarUrl?: string };
  dueDate?: string;
  /** When the issue was created and last updated in Jira (ISO). */
  createdAt?: string;
  updatedAt?: string;
  labels: string[];
  subtasks: { key: string; summary: string; statusName: string; category: Category }[];
  lastSyncedAt: string;
  missingSince?: string;
  commentsFetchedAt?: string;
}

export interface PrLink {
  id: number;
  repo: string;
  title: string;
  state: 'OPEN' | 'MERGED' | 'DECLINED' | 'SUPERSEDED';
  author?: string;
  reviewers: { name: string; approved: boolean }[];
  sourceBranch: string;
  destinationBranch: string;
  updatedAt: string;
  url: string;
  commits: { hash: string; message: string; author?: string; date: string }[];
}
export interface BranchLink {
  repo: string;
  name: string;
  url: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  statusId: string;
  priority: Priority;
  dueDate?: string;
  /** Local labels. Jira labels live in `jira.labels`. */
  labels: string[];
  /** Local subtask: id of the parent task (one level only). */
  parentId?: string;
  checklist: ChecklistItem[];
  comments: TaskComment[];
  /** Local note. The only free text a Jira task keeps (its description comes from Jira). */
  note?: string;
  listId: string;
  rank: number;
  archived: boolean;
  archivedBy?: 'user' | 'sync';
  createdAt: string;
  updatedAt: string;
  /** When the user last changed this task. `updatedAt` also moves when a sync changes Jira data. */
  editedAt?: string;
  jira?: JiraSnapshot;
  bitbucket?: { prs: PrLink[]; branches: BranchLink[]; lastSyncedAt: string };
}

/** Fields a Jira-linked task cannot change locally (R8.3). */
export const JIRA_LOCKED_FIELDS = ['title', 'description', 'statusId', 'priority', 'dueDate'] as const;

export interface Project {
  id: string;
  name: string;
  order: number;
}
export interface Folder {
  id: string;
  projectId: string;
  name: string;
  order: number;
}
export interface TaskList {
  id: string;
  projectId: string;
  folderId?: string;
  name: string;
  order: number;
}
export type StructureKind = 'projects' | 'folders' | 'lists';
export interface Structure {
  projects: Project[];
  folders: Folder[];
  lists: TaskList[];
}

export type NotificationKind = 'due-soon' | 'overdue' | 'jira-assigned' | 'jira-status' | 'pr-new' | 'pr-merged';
export const NOTIFICATION_KINDS: readonly NotificationKind[] = ['due-soon', 'overdue', 'jira-assigned', 'jira-status', 'pr-new', 'pr-merged'];
export interface NotificationItem {
  id: string;
  key: string;
  kind: NotificationKind;
  taskId?: string;
  title: string;
  message: string;
  createdAt: string;
  read: boolean;
}

export type TaskView = 'list' | 'board' | 'calendar';

export interface JiraConfig {
  enabled: boolean;
  baseUrl: string;
  email: string;
  jql: string;
  autoSync: boolean;
  intervalMin: number;
}
export const DEFAULT_JQL = 'assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC';
export const defaultJiraConfig = (): JiraConfig => ({ enabled: false, baseUrl: '', email: '', jql: DEFAULT_JQL, autoSync: true, intervalMin: 15 });

export interface BitbucketConfig {
  enabled: boolean;
  baseUrl: string;
  workspace: string;
  repos: string[];
  email: string;
}
export const DEFAULT_BITBUCKET_URL = 'https://api.bitbucket.org/2.0';
export const defaultBitbucketConfig = (): BitbucketConfig => ({ enabled: false, baseUrl: DEFAULT_BITBUCKET_URL, workspace: '', repos: [], email: '' });

export interface BitbucketInfo {
  configured: boolean;
  lastSyncAt?: string;
  lastError?: string;
  counts?: { prs: number; branches: number; tasks: number };
}

/** What the UI needs to know about the last Jira sync. */
export interface JiraInfo {
  configured: boolean;
  lastSyncAt?: string;
  lastError?: string;
  counts?: { created: number; updated: number; missing: number; restored: number };
}

export interface TaskSettings {
  general: { defaultView: TaskView; weekStart: 0 | 1; defaultListId: string; /** Day of the month a report period starts on (1 to 28). */ periodStartDay: number };
  jira: JiraConfig;
  bitbucket: BitbucketConfig;
  notifications: {
    dueSoonDays: number;
    kinds: Record<NotificationKind, boolean>;
  };
}
/**
 * Settings as the browser sees them. Tokens are never sent: `hasToken` only says whether one is stored.
 * To change a token the browser sends `token` (new value) or `token: null` (remove) inside `jira` / `bitbucket`.
 */
export type PublicSettings = Omit<TaskSettings, 'jira' | 'bitbucket'> & {
  jira: JiraConfig & { hasToken: boolean };
  bitbucket: BitbucketConfig & { hasToken: boolean };
};
export const defaultTaskSettings = (): TaskSettings => ({
  general: { defaultView: 'list', weekStart: 1, defaultListId: DEFAULT_LIST_ID, periodStartDay: 1 },
  jira: defaultJiraConfig(),
  bitbucket: defaultBitbucketConfig(),
  notifications: {
    dueSoonDays: 1,
    kinds: { 'due-soon': true, overdue: true, 'jira-assigned': true, 'jira-status': true, 'pr-new': true, 'pr-merged': true },
  },
});

export const defaultStatuses = (): Status[] => [
  { id: STATUS_TODO, name: 'To Do', category: 'todo', source: 'local', order: 0, color: '#94a3b8' },
  { id: STATUS_DOING, name: 'Doing', category: 'doing', source: 'local', order: 1, color: '#22d3ee' },
  { id: STATUS_DONE, name: 'Done', category: 'done', source: 'local', order: 2, color: '#34d399' },
];

export interface TaskBootstrap {
  tasks: Task[];
  structure: Structure;
  statuses: Status[];
  settings: PublicSettings;
  jira: JiraInfo;
  bitbucket: BitbucketInfo;
  unread: number;
}

/* ---------- helpers ---------- */

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const isId = (v: unknown): v is string => typeof v === 'string' && ID_PATTERN.test(v);

export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Adds `days` to a `YYYY-MM-DD` date (UTC arithmetic, no time zone drift). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Local calendar date of `d` as `YYYY-MM-DD`. */
export function localDate(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const statusById = (statuses: Status[], id: string): Status | undefined => statuses.find((s) => s.id === id);

/** The only place that decides "finished" (R5.6): the status category, never the name. */
export function isDone(task: Pick<Task, 'statusId'>, statuses: Status[]): boolean {
  return statusById(statuses, task.statusId)?.category === 'done';
}

export const isJiraTask = (t: Pick<Task, 'jira'>): boolean => Boolean(t.jira);

/** First status (by order) of a category, preferring local ones. */
export function firstStatusOf(statuses: Status[], category: Category): Status | undefined {
  const inCat = statuses.filter((s) => s.category === category).sort((a, b) => a.order - b.order);
  return inCat.find((s) => s.source === 'local') ?? inCat[0];
}

/* ---------- validation ---------- */

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function cleanLabels(raw: unknown): Validation<string[]> {
  if (!Array.isArray(raw)) return fail('labels must be a list.');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of raw) {
    if (typeof l !== 'string') return fail('labels must be text.');
    const t = l.trim();
    if (!t) continue;
    if (t.length > LIMITS.label) return fail(`A label is longer than ${LIMITS.label} characters.`);
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  if (out.length > LIMITS.labels) return fail(`At most ${LIMITS.labels} labels.`);
  return { ok: true, value: out };
}

export function cleanChecklist(raw: unknown, makeId: () => string): Validation<ChecklistItem[]> {
  if (!Array.isArray(raw)) return fail('checklist must be a list.');
  if (raw.length > LIMITS.checklistItems) return fail(`At most ${LIMITS.checklistItems} checklist items.`);
  const out: ChecklistItem[] = [];
  const ids = new Set<string>();
  for (const it of raw) {
    if (!isObj(it)) return fail('Invalid checklist item.');
    const text = typeof it.text === 'string' ? it.text.trim() : '';
    if (!text || text.length > LIMITS.checklistText) return fail(`Checklist text must be 1 to ${LIMITS.checklistText} characters.`);
    let id = isId(it.id) ? it.id : makeId();
    if (ids.has(id)) id = makeId();
    ids.add(id);
    out.push({ id, text, done: it.done === true });
  }
  return { ok: true, value: out };
}

export interface TaskPatch {
  title?: string;
  description?: string;
  statusId?: string;
  priority?: Priority;
  /** `null` clears the date. */
  dueDate?: string | null;
  labels?: string[];
  checklist?: ChecklistItem[];
  listId?: string;
  parentId?: string | null;
  archived?: boolean;
  note?: string;
}

/** Validates the fields of a create or patch body. Unknown fields are ignored. */
export function validateTaskPatch(raw: unknown, mode: 'create' | 'patch', makeId: () => string): Validation<TaskPatch> {
  if (!isObj(raw)) return fail('Body must be an object.');
  const out: TaskPatch = {};
  if (raw.title !== undefined || mode === 'create') {
    const t = typeof raw.title === 'string' ? raw.title.trim() : '';
    if (!t) return fail('Title is required.');
    if (t.length > LIMITS.title) return fail(`Title is longer than ${LIMITS.title} characters.`);
    out.title = t;
  }
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') return fail('description must be text.');
    if (raw.description.length > LIMITS.description) return fail(`Description is longer than ${LIMITS.description} characters.`);
    out.description = raw.description;
  }
  if (raw.statusId !== undefined) {
    if (!isId(raw.statusId)) return fail('Invalid status.');
    out.statusId = raw.statusId;
  }
  if (raw.priority !== undefined) {
    if (!(PRIORITIES as readonly unknown[]).includes(raw.priority)) return fail('Invalid priority.');
    out.priority = raw.priority as Priority;
  }
  if (raw.dueDate !== undefined) {
    if (raw.dueDate === null || raw.dueDate === '') out.dueDate = null;
    else if (isDateString(raw.dueDate)) out.dueDate = raw.dueDate;
    else return fail('dueDate must be YYYY-MM-DD.');
  }
  if (raw.labels !== undefined) {
    const l = cleanLabels(raw.labels);
    if (!l.ok) return l;
    out.labels = l.value;
  }
  if (raw.checklist !== undefined) {
    const c = cleanChecklist(raw.checklist, makeId);
    if (!c.ok) return c;
    out.checklist = c.value;
  }
  if (raw.listId !== undefined) {
    if (!isId(raw.listId)) return fail('Invalid list.');
    out.listId = raw.listId;
  }
  if (raw.parentId !== undefined) {
    if (raw.parentId === null || raw.parentId === '') out.parentId = null;
    else if (isId(raw.parentId)) out.parentId = raw.parentId;
    else return fail('Invalid parent.');
  }
  if (raw.archived !== undefined) {
    if (typeof raw.archived !== 'boolean') return fail('archived must be true or false.');
    out.archived = raw.archived;
  }
  if (raw.note !== undefined) {
    if (typeof raw.note !== 'string') return fail('note must be text.');
    if (raw.note.length > LIMITS.description) return fail(`Note is longer than ${LIMITS.description} characters.`);
    out.note = raw.note;
  }
  return { ok: true, value: out };
}

export function cleanName(raw: unknown, what = 'Name'): Validation<string> {
  const n = typeof raw === 'string' ? raw.trim() : '';
  if (!n) return fail(`${what} is required.`);
  if (n.length > LIMITS.name) return fail(`${what} is longer than ${LIMITS.name} characters.`);
  return { ok: true, value: n };
}

export function cleanCommentBody(raw: unknown): Validation<string> {
  const b = typeof raw === 'string' ? raw.trim() : '';
  if (!b) return fail('Comment is empty.');
  if (b.length > LIMITS.comment) return fail(`Comment is longer than ${LIMITS.comment} characters.`);
  return { ok: true, value: b };
}

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Validates the full list of local statuses sent by the client. */
export function validateLocalStatuses(raw: unknown, makeId: () => string): Validation<Status[]> {
  if (!Array.isArray(raw) || raw.length === 0) return fail('At least one status is required.');
  if (raw.length > 30) return fail('At most 30 local statuses.');
  const out: Status[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    if (!isObj(s)) return fail('Invalid status.');
    const name = cleanName(s.name, 'Status name');
    if (!name.ok) return name;
    if (!(CATEGORIES as readonly unknown[]).includes(s.category)) return fail('Every status needs a category.');
    if (s.color !== undefined && s.color !== '' && !(typeof s.color === 'string' && COLOR_RE.test(s.color))) return fail('Invalid color.');
    let id = isId(s.id) ? s.id : makeId();
    if (ids.has(id)) id = makeId();
    ids.add(id);
    const nk = name.value.toLowerCase();
    if (names.has(nk)) return fail(`Duplicate status name: ${name.value}.`);
    names.add(nk);
    out.push({ id, name: name.value, category: s.category as Category, source: 'local', order: i, ...(s.color ? { color: s.color as string } : {}) });
  }
  if (!out.some((s) => s.category === 'todo')) return fail('Need at least one To Do status.');
  if (!out.some((s) => s.category === 'done')) return fail('Need at least one Done status.');
  return { ok: true, value: out };
}

/** `has` tells whether a token will be stored after this update (decided by the store from the token field). */
export function validateSettings(raw: unknown, current: TaskSettings, has: { jira: boolean; bitbucket: boolean } = { jira: false, bitbucket: false }): Validation<TaskSettings> {
  if (!isObj(raw)) return fail('Body must be an object.');
  const next: TaskSettings = JSON.parse(JSON.stringify(current));
  if (raw.general !== undefined) {
    if (!isObj(raw.general)) return fail('Invalid general settings.');
    const g = raw.general;
    if (g.defaultView !== undefined) {
      if (g.defaultView !== 'list' && g.defaultView !== 'board' && g.defaultView !== 'calendar') return fail('Invalid default view.');
      next.general.defaultView = g.defaultView;
    }
    if (g.weekStart !== undefined) {
      if (g.weekStart !== 0 && g.weekStart !== 1) return fail('weekStart must be 0 or 1.');
      next.general.weekStart = g.weekStart;
    }
    if (g.defaultListId !== undefined) {
      if (!isId(g.defaultListId)) return fail('Invalid default list.');
      next.general.defaultListId = g.defaultListId;
    }
    if (g.periodStartDay !== undefined) {
      if (typeof g.periodStartDay !== 'number' || !Number.isInteger(g.periodStartDay) || g.periodStartDay < 1 || g.periodStartDay > 28) return fail('Tanggal mulai periode harus bilangan bulat 1 sampai 28.');
      next.general.periodStartDay = g.periodStartDay;
    }
  }
  if (raw.jira !== undefined) {
    const j = validateJiraConfig(raw.jira, next.jira, has.jira);
    if (!j.ok) return j;
    next.jira = j.value;
  }
  if (raw.bitbucket !== undefined) {
    const b = validateBitbucketConfig(raw.bitbucket, next.bitbucket, has.bitbucket);
    if (!b.ok) return b;
    next.bitbucket = b.value;
  }
  if (raw.notifications !== undefined) {
    if (!isObj(raw.notifications)) return fail('Invalid notification settings.');
    const n = raw.notifications;
    if (n.dueSoonDays !== undefined) {
      if (typeof n.dueSoonDays !== 'number' || !Number.isInteger(n.dueSoonDays) || n.dueSoonDays < 0 || n.dueSoonDays > 14) return fail('dueSoonDays must be a whole number from 0 to 14.');
      next.notifications.dueSoonDays = n.dueSoonDays;
    }
    if (n.kinds !== undefined) {
      if (!isObj(n.kinds)) return fail('Invalid notification kinds.');
      for (const k of NOTIFICATION_KINDS) {
        const v = n.kinds[k];
        if (v === undefined) continue;
        if (typeof v !== 'boolean') return fail(`Notification "${k}" must be true or false.`);
        next.notifications.kinds[k] = v;
      }
    }
  }
  return { ok: true, value: next };
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/**
 * Validates the `token` field of a settings update.
 * `undefined` (or an empty string) keeps the stored token, `null` removes it, a string replaces it.
 */
export function validateToken(raw: unknown): Validation<string | null | undefined> {
  if (raw === undefined || raw === '') return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return fail('Token tidak valid.');
  const t = raw.trim();
  if (!t) return { ok: true, value: undefined };
  if (t.length > 2048) return fail('Token terlalu panjang.');
  if (!/^[\x21-\x7e]+$/.test(t)) return fail('Token tidak boleh berisi spasi atau karakter kontrol.');
  return { ok: true, value: t };
}

/** Merges a partial Jira config into `current` and validates the result. */
export function validateJiraConfig(raw: unknown, current: JiraConfig, hasToken = false): Validation<JiraConfig> {
  if (!isObj(raw)) return fail('Invalid Jira settings.');
  const next: JiraConfig = { ...current };
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return fail('enabled must be true or false.');
    next.enabled = raw.enabled;
  }
  if (raw.autoSync !== undefined) {
    if (typeof raw.autoSync !== 'boolean') return fail('autoSync must be true or false.');
    next.autoSync = raw.autoSync;
  }
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string') return fail('Invalid Jira URL.');
    if (raw.baseUrl.trim() === '') next.baseUrl = '';
    else {
      const c = checkBaseUrl('jira', raw.baseUrl);
      if (!c.ok) return fail(c.error);
      next.baseUrl = c.url;
    }
  }
  if (raw.email !== undefined) {
    if (typeof raw.email !== 'string') return fail('Invalid email.');
    const e = raw.email.trim();
    if (e && (e.length > 254 || !EMAIL_RE.test(e))) return fail('Email tidak valid.');
    next.email = e;
  }
  if (raw.jql !== undefined) {
    if (typeof raw.jql !== 'string') return fail('Invalid JQL.');
    const q = raw.jql.trim();
    if (q.length > 2000) return fail('JQL maksimal 2.000 karakter.');
    next.jql = q || DEFAULT_JQL;
  }
  if (raw.intervalMin !== undefined) {
    if (typeof raw.intervalMin !== 'number' || !Number.isInteger(raw.intervalMin) || raw.intervalMin < 5 || raw.intervalMin > 120) return fail('Interval sync harus 5 sampai 120 menit.');
    next.intervalMin = raw.intervalMin;
  }
  if (next.enabled && (!next.baseUrl || !next.email || !hasToken)) return fail('Lengkapi URL, email, dan token Jira sebelum mengaktifkan sync.');
  return { ok: true, value: next };
}

/** Maps a Jira priority name to the local scale (used for sorting and filtering). */
export function priorityFromJira(name: string | undefined): Priority {
  switch ((name ?? '').trim().toLowerCase()) {
    case 'highest':
    case 'blocker':
    case 'critical':
      return 'highest';
    case 'high':
    case 'major':
      return 'high';
    case 'low':
    case 'minor':
      return 'low';
    case 'lowest':
    case 'trivial':
      return 'lowest';
    default:
      return 'medium';
  }
}

/** Merges a partial Bitbucket config into `current` and validates the result. */
export function validateBitbucketConfig(raw: unknown, current: BitbucketConfig, hasToken = false): Validation<BitbucketConfig> {
  if (!isObj(raw)) return fail('Invalid Bitbucket settings.');
  const next: BitbucketConfig = { ...current, repos: [...current.repos] };
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') return fail('enabled must be true or false.');
    next.enabled = raw.enabled;
  }
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string') return fail('Invalid Bitbucket URL.');
    if (raw.baseUrl.trim() === '') next.baseUrl = DEFAULT_BITBUCKET_URL;
    else {
      const c = checkBaseUrl('bitbucket', raw.baseUrl);
      if (!c.ok) return fail(c.error);
      next.baseUrl = c.url;
    }
  }
  if (raw.workspace !== undefined) {
    if (typeof raw.workspace !== 'string') return fail('Invalid workspace.');
    const w = raw.workspace.trim();
    if (w && !SLUG_SEGMENT_RE.test(w)) return fail('Workspace tidak valid.');
    next.workspace = w;
  }
  if (raw.repos !== undefined) {
    if (!Array.isArray(raw.repos) || raw.repos.length > 50) return fail('Pilih paling banyak 50 repository.');
    const seen = new Set<string>();
    for (const r of raw.repos) {
      if (typeof r !== 'string' || !SLUG_SEGMENT_RE.test(r)) return fail('Nama repository tidak valid.');
      seen.add(r);
    }
    next.repos = [...seen];
  }
  if (raw.email !== undefined) {
    if (typeof raw.email !== 'string') return fail('Invalid email.');
    const e = raw.email.trim();
    if (e && (e.length > 254 || !EMAIL_RE.test(e))) return fail('Email tidak valid.');
    next.email = e;
  }
  if (next.enabled && (!next.workspace || next.repos.length === 0 || !next.email || !hasToken)) {
    return fail('Lengkapi workspace, repository, email, dan token Bitbucket sebelum mengaktifkan sync.');
  }
  return { ok: true, value: next };
}
