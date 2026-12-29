/**
 * Which dates count as "activity" of a task. One place, so the rule is easy to read and to change.
 * Only what the app really knows is used: nothing is guessed (for example there is no "finished on" date).
 */
import { localDate, type Task } from './task.js';
import { inRange, type DateRange } from './taskPeriod.js';

export type ActivityKind = 'created' | 'updated' | 'comment' | 'commit' | 'pr' | 'due';

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['created', 'updated', 'comment', 'commit', 'pr', 'due'];
export const ACTIVITY_LABEL: Record<ActivityKind, string> = {
  created: 'Dibuat',
  updated: 'Diubah',
  comment: 'Komentar',
  commit: 'Commit',
  pr: 'Pull request',
  due: 'Jatuh tempo',
};
/** A due date is a plan, not work done, so it is off unless the user asks for it. */
export const DEFAULT_ACTIVITY_KINDS: readonly ActivityKind[] = ['created', 'updated', 'comment', 'commit', 'pr'];

export interface ActivityHit {
  kind: ActivityKind;
  /** Local calendar date, `YYYY-MM-DD`. */
  date: string;
}

/** The local calendar date of an ISO instant, or `null` when it is not a date. */
export function toLocalDate(iso: unknown): string | null {
  if (typeof iso !== 'string' || !iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : localDate(new Date(t));
}

/**
 * Every dated event of a task.
 * - Local task: created, last edit (`editedAt`, else `updatedAt`), comments, due date.
 * - Jira task: created and updated *in Jira* (when synced), the user's own edits (`editedAt`), comments (Jira comments only
 *   when they were loaded), due date. The time of the first sync is not an event.
 * - Linked Bitbucket data: commit dates and pull request updates.
 */
export function taskActivities(t: Task): ActivityHit[] {
  const out: ActivityHit[] = [];
  const add = (kind: ActivityKind, iso: unknown) => {
    const date = toLocalDate(iso);
    if (date) out.push({ kind, date });
  };
  if (t.jira) {
    add('created', t.jira.createdAt);
    add('updated', t.jira.updatedAt);
    add('updated', t.editedAt);
  } else {
    add('created', t.createdAt);
    add('updated', t.editedAt ?? t.updatedAt);
  }
  for (const c of t.comments) add('comment', c.createdAt);
  for (const pr of t.bitbucket?.prs ?? []) {
    add('pr', pr.updatedAt);
    for (const c of pr.commits) add('commit', c.date);
  }
  if (t.dueDate) out.push({ kind: 'due', date: t.dueDate });
  return out;
}

/** The events inside `range`, limited to the chosen kinds. */
export function hitsInRange(t: Task, range: DateRange, kinds: readonly ActivityKind[]): ActivityHit[] {
  const want = new Set(kinds);
  return taskActivities(t).filter((h) => want.has(h.kind) && inRange(h.date, range));
}

export interface HitSummary {
  kind: ActivityKind;
  count: number;
  /** Latest date of this kind, `YYYY-MM-DD`. */
  last: string;
}

/** One entry per kind, in the fixed kind order. */
export function summarizeHits(hits: ActivityHit[]): HitSummary[] {
  const m = new Map<ActivityKind, HitSummary>();
  for (const h of hits) {
    const s = m.get(h.kind);
    if (!s) m.set(h.kind, { kind: h.kind, count: 1, last: h.date });
    else {
      s.count++;
      if (h.date > s.last) s.last = h.date;
    }
  }
  return ACTIVITY_KINDS.flatMap((k) => (m.has(k) ? [m.get(k)!] : []));
}
