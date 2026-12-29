import { isDateString, type Category, type JiraSnapshot, type Status, type TaskComment } from '../../../shared/task.js';
import { adfToText } from './adf.js';

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '');
const isoOf = (v: unknown): string | undefined => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
};
const httpUrl = (v: unknown): string | undefined => (typeof v === 'string' && /^https?:\/\//i.test(v) && v.length <= 500 ? v : undefined);

export const CATEGORY_COLOR: Record<Category, string> = { todo: '#94a3b8', doing: '#22d3ee', done: '#34d399' };

/** Jira `statusCategory.key` (new / indeterminate / done) to the app category. Unknown keys count as doing. */
export function categoryFromJira(key: unknown): Category {
  return key === 'new' ? 'todo' : key === 'done' ? 'done' : 'doing';
}

export const jiraStatusId = (projectKey: string, statusId: string) => `jira:${projectKey}:${statusId}`;

export function mapStatus(projectKey: string, s: Obj, order: number): Status | null {
  const id = str(s?.id, 40);
  const name = str(s?.name, 80);
  if (!id || !name) return null;
  const category = categoryFromJira(s?.statusCategory?.key);
  return { id: jiraStatusId(projectKey, id), name, category, source: 'jira', order, color: CATEGORY_COLOR[category], projectKey };
}

/** Response of `GET /project/{key}/statuses` (a list per issue type) to a flat, ordered list. */
export function mapProjectStatuses(projectKey: string, json: unknown): Status[] {
  const out: Status[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(json)) return out;
  for (const type of json) {
    for (const s of Array.isArray(type?.statuses) ? type.statuses : []) {
      const m = mapStatus(projectKey, s, out.length);
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
      }
    }
  }
  return out;
}

export function mapIssue(issue: unknown, baseUrl: string, now: string): JiraSnapshot | null {
  if (!isObj(issue) || !isObj(issue.fields)) return null;
  const key = str(issue.key, 40);
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) return null;
  const f = issue.fields;
  const projectKey = str(f.project?.key, 40) || key.split('-')[0];
  const statusId = str(f.status?.id, 40);
  if (!statusId) return null;
  const a = f.assignee;
  const labels = (Array.isArray(f.labels) ? f.labels : []).filter((l: unknown): l is string => typeof l === 'string').map((l: string) => str(l, 40)).filter(Boolean).slice(0, 20);
  const subtasks = (Array.isArray(f.subtasks) ? f.subtasks : []).slice(0, 100).flatMap((s: Obj) => {
    const k = str(s?.key, 40);
    if (!k) return [];
    return [{ key: k, summary: str(s?.fields?.summary, 300), statusName: str(s?.fields?.status?.name, 80), category: categoryFromJira(s?.fields?.status?.statusCategory?.key) }];
  });
  const avatar = httpUrl(a?.avatarUrls?.['48x48'] ?? a?.avatarUrls?.['32x32']);
  return {
    key,
    url: `${baseUrl}/browse/${key}`,
    projectKey,
    projectName: str(f.project?.name, 120) || projectKey,
    summary: str(f.summary, 300) || key,
    description: adfToText(f.description),
    statusId: jiraStatusId(projectKey, statusId),
    ...(f.priority?.name ? { priorityName: str(f.priority.name, 40) } : {}),
    ...(a?.accountId ? { assignee: { accountId: str(a.accountId, 128), displayName: str(a.displayName, 120) || 'Tanpa nama', ...(avatar ? { avatarUrl: avatar } : {}) } } : {}),
    ...(isDateString(f.duedate) ? { dueDate: f.duedate } : {}),
    ...(isoOf(f.created) ? { createdAt: isoOf(f.created) } : {}),
    ...(isoOf(f.updated) ? { updatedAt: isoOf(f.updated) } : {}),
    labels,
    subtasks,
    lastSyncedAt: now,
  };
}

/** The status an issue itself reports, used when the project status list lacks it. */
export function statusOfIssue(issue: unknown): Status | null {
  const f = (issue as Obj)?.fields;
  const projectKey = str(f?.project?.key, 40) || str((issue as Obj)?.key, 40).split('-')[0];
  return projectKey && f?.status ? mapStatus(projectKey, f.status, 999) : null;
}

export function mapComments(json: unknown): TaskComment[] {
  const list = isObj(json) && Array.isArray(json.comments) ? json.comments : [];
  return list.slice(0, 100).flatMap((c: Obj) => {
    const id = str(c?.id, 40).replace(/[^A-Za-z0-9_-]/g, '');
    const body = adfToText(c?.body, 5000);
    if (!id || !body) return [];
    const created = typeof c.created === 'string' && !Number.isNaN(Date.parse(c.created)) ? new Date(c.created).toISOString() : new Date(0).toISOString();
    return [{ id: `jira_${id}`, body, createdAt: created, source: 'jira' as const, ...(c.author?.displayName ? { author: str(c.author.displayName, 120) } : {}) }];
  });
}
