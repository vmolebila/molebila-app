import { randomBytes } from 'node:crypto';
import { HttpError } from '../../fsutil.js';
import { LIMITS, priorityFromJira, type JiraInfo, type JiraSnapshot, type NotificationKind, type Status, type Task } from '../../../shared/task.js';
import { checkBaseUrl } from '../../../shared/taskNet.js';
import type { TaskStore } from '../store.js';
import { JiraClient, JiraError } from './client.js';
import { mapComments, mapIssue, mapProjectStatuses, statusOfIssue } from './map.js';

export type SyncCounts = NonNullable<JiraInfo['counts']>;
export interface SyncResult extends SyncCounts {
  at: string;
  capped: boolean;
}

export interface NotifyCandidate {
  key: string;
  kind: NotificationKind;
  taskId?: string;
  title: string;
  message: string;
}

const newId = () => `t_${randomBytes(8).toString('hex')}`;

/** Everything that identifies Jira content (the sync time and local bookkeeping do not count). */
const stable = (s: JiraSnapshot) => JSON.stringify({ ...s, lastSyncedAt: undefined, missingSince: undefined, commentsFetchedAt: undefined });

export interface PlanInput {
  existing: Task[];
  snapshots: JiraSnapshot[];
  statuses: Status[];
  defaultListId: string;
  now: string;
  /** True when the search stopped at the issue cap: absent issues are then not treated as gone. */
  capped: boolean;
  makeId?: () => string;
}

/**
 * Pure: how a list of Jira snapshots changes the task list (R11.4 to R11.5). Local fields are never touched.
 * Tasks are only archived, never deleted.
 */
export function planSync(i: PlanInput): { tasks: Task[]; counts: SyncCounts; notes: NotifyCandidate[] } {
  const makeId = i.makeId ?? newId;
  const counts: SyncCounts = { created: 0, updated: 0, missing: 0, restored: 0 };
  const notes: NotifyCandidate[] = [];
  const tasks = i.existing;
  const byKey = new Map<string, Task>();
  for (const t of tasks) if (t.jira) byKey.set(t.jira.key, t);
  const statusName = (id: string) => i.statuses.find((s) => s.id === id)?.name ?? '';
  const rankByList = new Map<string, number>();
  for (const t of tasks) rankByList.set(t.listId, Math.max(rankByList.get(t.listId) ?? 0, t.rank));
  const seen = new Set<string>();

  for (const snap of i.snapshots) {
    seen.add(snap.key);
    const t = byKey.get(snap.key);
    if (!t) {
      const rank = (rankByList.get(i.defaultListId) ?? 0) + LIMITS.rankStep;
      rankByList.set(i.defaultListId, rank);
      const task: Task = {
        id: makeId(),
        title: snap.summary,
        description: snap.description,
        statusId: snap.statusId,
        priority: priorityFromJira(snap.priorityName),
        ...(snap.dueDate ? { dueDate: snap.dueDate } : {}),
        labels: [],
        checklist: [],
        comments: [],
        listId: i.defaultListId,
        rank,
        archived: false,
        createdAt: i.now,
        updatedAt: i.now,
        jira: snap,
      };
      tasks.push(task);
      byKey.set(snap.key, task);
      counts.created++;
      notes.push({ key: `jira-assigned:${snap.key}`, kind: 'jira-assigned', taskId: task.id, title: 'Task Jira baru', message: `${snap.key} ${snap.summary}` });
      continue;
    }
    const old = t.jira!;
    const changed = stable(old) !== stable(snap);
    if (old.statusId !== snap.statusId) {
      notes.push({ key: `jira-status:${snap.key}:${snap.statusId}`, kind: 'jira-status', taskId: t.id, title: 'Status Jira berubah', message: `${snap.key}: ${statusName(old.statusId) || '?'} → ${statusName(snap.statusId) || '?'}` });
    }
    if (old.missingSince) {
      counts.restored++;
      if (t.archivedBy === 'sync') {
        t.archived = false;
        delete t.archivedBy;
      }
    }
    t.jira = { ...snap, ...(old.commentsFetchedAt ? { commentsFetchedAt: old.commentsFetchedAt } : {}) };
    if (changed || old.missingSince) {
      t.title = snap.summary;
      t.description = snap.description;
      t.statusId = snap.statusId;
      t.priority = priorityFromJira(snap.priorityName);
      if (snap.dueDate) t.dueDate = snap.dueDate;
      else delete t.dueDate;
      t.updatedAt = i.now;
      if (changed) counts.updated++;
    }
  }

  if (!i.capped) {
    for (const t of tasks) {
      if (!t.jira || seen.has(t.jira.key) || t.jira.missingSince) continue;
      t.jira.missingSince = i.now.slice(0, 10);
      if (!t.archived) {
        t.archived = true;
        t.archivedBy = 'sync';
      }
      t.updatedAt = i.now;
      counts.missing++;
    }
  }
  return { tasks, counts, notes };
}

export interface JiraSyncOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/** Runs Jira syncs for one user's TaskStore. One run at a time: a second call gets the running one (R11.2). */
export class JiraSync {
  private inflight: Promise<SyncResult> | null = null;
  constructor(private store: TaskStore, private opts: JiraSyncOptions = {}) {}

  private async client(requireEnabled: boolean): Promise<{ client: JiraClient; baseUrl: string; jql: string }> {
    const cfg = await this.store.getJiraConfig();
    if (requireEnabled && !cfg.enabled) throw new HttpError(400, 'Sync Jira belum diaktifkan di Pengaturan.');
    if (!cfg.baseUrl || !cfg.email) throw new HttpError(400, 'Lengkapi URL dan email Jira di Pengaturan.');
    const url = checkBaseUrl('jira', cfg.baseUrl);
    if (!url.ok) throw new HttpError(400, url.error);
    const token = await this.store.getToken('jira');
    if (!token) throw new HttpError(400, 'Token Jira belum diisi di Pengaturan.');
    const client = new JiraClient({ baseUrl: url.url, email: cfg.email, fetchImpl: this.opts.fetchImpl, sleep: this.opts.sleep }, token);
    return { client, baseUrl: url.url, jql: cfg.jql };
  }

  async test(): Promise<{ displayName: string }> {
    try {
      const { client } = await this.client(false);
      const me = await client.myself();
      return { displayName: me.displayName };
    } catch (e) {
      throw asHttp(e);
    }
  }

  run(): Promise<SyncResult> {
    if (this.inflight) return this.inflight;
    const p = this.doRun().finally(() => {
      this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  private async doRun(): Promise<SyncResult> {
    try {
      const { client, baseUrl, jql } = await this.client(true);
      const at = (this.opts.now?.() ?? new Date()).toISOString();
      const { issues, capped } = await client.searchIssues(jql);
      const snapshots: JiraSnapshot[] = [];
      for (const issue of issues) {
        const s = mapIssue(issue, baseUrl, at);
        if (s) snapshots.push(s);
      }
      // Statuses: the project lists give order, the issues cover anything the lists lack.
      const fresh = new Map<string, Status>();
      for (const key of [...new Set(snapshots.map((s) => s.projectKey))]) {
        try {
          for (const st of mapProjectStatuses(key, await client.projectStatuses(key))) fresh.set(st.id, st);
        } catch (e) {
          if (e instanceof JiraError && (e.kind === 'network' || e.kind === 'timeout' || e.kind === 'rate-limit')) throw e;
        }
      }
      let extra = 1000;
      for (const issue of issues) {
        const st = statusOfIssue(issue);
        if (st && !fresh.has(st.id)) fresh.set(st.id, { ...st, order: extra++ });
      }
      const old = await this.store.getJiraStatuses();
      const merged = [...fresh.values(), ...old.filter((s) => !fresh.has(s.id))];
      const defaultListId = await this.store.getDefaultListId();
      let notes: NotifyCandidate[] = [];
      const counts = await this.store.applyJiraSync(
        (existing) => {
          const plan = planSync({ existing, snapshots, statuses: merged, defaultListId, now: at, capped });
          notes = plan.notes;
          return { tasks: plan.tasks, counts: plan.counts };
        },
        merged,
        at,
      );
      await this.store.addNotificationsFiltered(notes);
      return { ...counts, at, capped };
    } catch (e) {
      const err = asHttp(e);
      await this.store.setJiraError(err.message).catch(() => {});
      throw err;
    }
  }

  /** Loads the Jira comments of one task and keeps them in the task (R11.6). */
  async comments(taskId: string): Promise<Task> {
    const task = await this.store.getTask(taskId);
    if (!task.jira) throw new HttpError(400, 'Task ini tidak terhubung ke Jira.');
    try {
      const { client } = await this.client(false);
      const list = mapComments(await client.comments(task.jira.key));
      return await this.store.setJiraComments(taskId, list, (this.opts.now?.() ?? new Date()).toISOString());
    } catch (e) {
      throw asHttp(e);
    }
  }
}

function asHttp(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof JiraError) return new HttpError(e.kind === 'config' ? 400 : 502, e.message);
  return new HttpError(500, 'Sync Jira gagal karena kesalahan internal.');
}
