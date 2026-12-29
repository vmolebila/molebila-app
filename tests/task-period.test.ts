import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { TaskStore } from '../server/task/store.js';
import { mapIssue } from '../server/task/jira/map.js';
import { defaultStatuses, defaultTaskSettings, localDate, validateSettings, type Task } from '../shared/task.js';
import { ACTIVITY_LABEL, DEFAULT_ACTIVITY_KINDS, hitsInRange, summarizeHits, taskActivities, toLocalDate } from '../shared/taskActivityDates.js';
import { clampStartDay, cycleRange, dateLabel, inRange, monthRange, parsePeriodSpec, rangeError, rangeLabel, resolvePeriod, specLabel } from '../shared/taskPeriod.js';
import { applyQuery, emptyQuery, periodHits, periodRange, type QueryContext } from '../shared/taskQuery.js';
import { issueJson } from './helpers/mockJira.js';

describe('cycle periods (start day)', () => {
  it('start day 14: from the 14th of this month to the 13th of next month', () => {
    expect(cycleRange('2026-10-20', 14)).toEqual({ from: '2026-10-14', to: '2026-11-13' });
    expect(cycleRange('2026-10-14', 14)).toEqual({ from: '2026-10-14', to: '2026-11-13' }); // the start day is already in the new cycle
    expect(cycleRange('2026-11-13', 14)).toEqual({ from: '2026-10-14', to: '2026-11-13' }); // the end day is still in the old one
    expect(cycleRange('2026-10-05', 14)).toEqual({ from: '2026-09-14', to: '2026-10-13' });
  });
  it('crosses the year end in both directions', () => {
    expect(cycleRange('2026-12-20', 14)).toEqual({ from: '2026-12-14', to: '2027-01-13' });
    expect(cycleRange('2027-01-05', 14)).toEqual({ from: '2026-12-14', to: '2027-01-13' });
  });
  it('previous and next cycle', () => {
    expect(cycleRange('2026-10-20', 14, -1)).toEqual({ from: '2026-09-14', to: '2026-10-13' });
    expect(cycleRange('2026-10-20', 14, 1)).toEqual({ from: '2026-11-14', to: '2026-12-13' });
    expect(cycleRange('2026-01-10', 14, -1)).toEqual({ from: '2025-11-14', to: '2025-12-13' });
  });
  it('start day 1 is the calendar month (also February, leap year)', () => {
    expect(cycleRange('2026-10-20', 1)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(cycleRange('2026-02-10', 1)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(cycleRange('2028-02-10', 1)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('start day 28 works in February', () => {
    expect(cycleRange('2026-02-28', 28)).toEqual({ from: '2026-02-28', to: '2026-03-27' });
    expect(cycleRange('2026-02-27', 28)).toEqual({ from: '2026-01-28', to: '2026-02-27' });
  });
  it('every day belongs to exactly one cycle, and cycles are back to back', () => {
    for (const sd of [1, 14, 28]) {
      let prevEnd = '';
      for (let i = 0; i < 400; i++) {
        const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
        const r = cycleRange(day, sd);
        expect(inRange(day, r), `${day} sd=${sd}`).toBe(true);
        const next = cycleRange(r.to === day ? day : day, sd, 1);
        expect(next.from > r.to).toBe(true);
        expect(new Date(`${next.from}T00:00:00Z`).getTime() - new Date(`${r.to}T00:00:00Z`).getTime()).toBe(86_400_000);
        prevEnd = r.to;
      }
      expect(prevEnd).toBeTruthy();
    }
  });
  it('clamps the start day to 1 to 28', () => {
    expect([clampStartDay(0), clampStartDay(31), clampStartDay(14.9), clampStartDay('x'), clampStartDay(undefined)]).toEqual([1, 28, 14, 1, 1]);
  });
});

describe('period specs', () => {
  const today = '2026-10-20';
  it('resolves each mode', () => {
    expect(resolvePeriod({ mode: 'day', date: '2026-10-01' }, today, 14)).toEqual({ from: '2026-10-01', to: '2026-10-01' });
    expect(resolvePeriod({ mode: 'range', from: '2026-10-01', to: '2026-10-05' }, today, 14)).toEqual({ from: '2026-10-01', to: '2026-10-05' });
    expect(resolvePeriod({ mode: 'cycle', offset: 0 }, today, 14)).toEqual({ from: '2026-10-14', to: '2026-11-13' });
    expect(resolvePeriod({ mode: 'month', offset: -1 }, today, 14)).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(resolvePeriod({ mode: 'recent', days: 7 }, today, 14)).toEqual({ from: '2026-10-14', to: '2026-10-20' });
    expect(resolvePeriod({ mode: 'recent', days: 1 }, today, 14)).toEqual({ from: today, to: today });
    expect(monthRange('2026-12-31', 1)).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });
  it('a relative spec follows the date, so it stays right tomorrow', () => {
    const spec = { mode: 'cycle', offset: 0 } as const;
    expect(resolvePeriod(spec, '2026-11-13', 14).to).toBe('2026-11-13');
    expect(resolvePeriod(spec, '2026-11-14', 14)).toEqual({ from: '2026-11-14', to: '2026-12-13' });
  });
  it('validates a custom range', () => {
    expect(rangeError({ from: '2026-10-01', to: '2026-10-31' })).toBeNull();
    expect(rangeError({ from: '2026-10-05', to: '2026-10-01' })).toMatch(/tidak boleh setelah/);
    expect(rangeError({ from: '', to: '2026-10-01' })).toMatch(/Isi tanggal/);
    expect(rangeError({ from: '2026-02-30', to: '2026-03-01' })).toMatch(/Isi tanggal/);
    expect(rangeError({ from: '2025-01-01', to: '2026-12-31' })).toMatch(/terlalu panjang/);
    expect(rangeError({ from: '2026-01-01', to: '2026-03-31' }, 92)).toBeNull(); // 90 days
    expect(rangeError({ from: '2026-01-01', to: '2026-04-30' }, 92)).toMatch(/92/);
  });
  it('labels in Indonesian', () => {
    expect(dateLabel('2026-10-14')).toBe('14 Okt 2026');
    expect(rangeLabel({ from: '2026-10-14', to: '2026-11-13' })).toBe('14 Okt 2026 – 13 Nov 2026');
    expect(rangeLabel({ from: '2026-10-14', to: '2026-10-14' })).toBe('14 Okt 2026');
    expect(specLabel({ mode: 'cycle', offset: 0 }, today, 14)).toBe('Periode ini: 14 Okt 2026 – 13 Nov 2026');
    expect(specLabel({ mode: 'cycle', offset: -1 }, today, 14)).toMatch(/^Periode lalu: 14 Sep 2026/);
  });
  it('reads a stored spec safely', () => {
    expect(parsePeriodSpec({ mode: 'cycle', offset: 0 })).toEqual({ mode: 'cycle', offset: 0 });
    expect(parsePeriodSpec({ mode: 'day', date: '2026-10-01' })).toEqual({ mode: 'day', date: '2026-10-01' });
    for (const bad of [null, 5, 'x', {}, { mode: 'day', date: '2026-13-01' }, { mode: 'cycle', offset: 99 }, { mode: 'cycle', offset: 1.5 }, { mode: 'recent', days: 0 }, { mode: 'range', from: 'a', to: 'b' }, { mode: 'nope' }]) {
      expect(parsePeriodSpec(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it('the start day is validated in settings', () => {
    const cur = defaultTaskSettings();
    expect(validateSettings({ general: { periodStartDay: 14 } }, cur)).toMatchObject({ ok: true, value: { general: { periodStartDay: 14 } } });
    for (const bad of [0, 29, 14.5, '14', null]) expect(validateSettings({ general: { periodStartDay: bad } }, cur).ok, String(bad)).toBe(false);
    expect(cur.general.periodStartDay).toBe(1);
  });
});

const base = (o: Partial<Task>): Task => ({
  id: 't1', title: 'T', description: '', statusId: 'st_todo', priority: 'medium', labels: [], checklist: [], comments: [],
  listId: 'l_inbox', rank: 1, archived: false, createdAt: '2026-01-01T00:00:00', updatedAt: '2026-01-01T00:00:00', ...o,
});
// Local-time strings (no zone) so the tests give the same dates in every time zone.
const at = (date: string, time = '12:00:00') => `${date}T${time}`;

describe('task activity dates', () => {
  it('local task: created, last edit, comments, due date', () => {
    const t = base({ createdAt: at('2026-10-01'), updatedAt: at('2026-10-09'), editedAt: at('2026-10-05'), dueDate: '2026-10-30', comments: [{ id: 'c', body: 'x', createdAt: at('2026-10-07'), source: 'local' }] });
    expect(taskActivities(t).map((h) => `${h.kind}:${h.date}`).sort()).toEqual(['comment:2026-10-07', 'created:2026-10-01', 'due:2026-10-30', 'updated:2026-10-05']);
  });
  it('local task without editedAt falls back to updatedAt', () => {
    expect(taskActivities(base({ createdAt: at('2026-10-01'), updatedAt: at('2026-10-09') })).filter((h) => h.kind === 'updated')).toEqual([{ kind: 'updated', date: '2026-10-09' }]);
  });
  it('Jira task: uses the dates from Jira, not the time of the first sync', () => {
    const t = base({
      createdAt: at('2026-12-01'), updatedAt: at('2026-12-01'),
      jira: { key: 'PRJ-1', url: 'u', projectKey: 'PRJ', projectName: 'P', summary: 's', description: '', statusId: 'jira:PRJ:1', labels: [], subtasks: [], lastSyncedAt: at('2026-12-01'), createdAt: at('2026-09-10'), updatedAt: at('2026-10-02') },
    });
    expect(taskActivities(t).map((h) => `${h.kind}:${h.date}`).sort()).toEqual(['created:2026-09-10', 'updated:2026-10-02']);
    const noDates = base({ createdAt: at('2026-12-01'), updatedAt: at('2026-12-01'), jira: { ...t.jira!, createdAt: undefined, updatedAt: undefined } });
    expect(taskActivities(noDates)).toEqual([]);
  });
  it('linked commits and pull requests count', () => {
    const t = base({
      createdAt: at('2026-01-01'), updatedAt: at('2026-01-01'),
      bitbucket: { lastSyncedAt: 'x', branches: [], prs: [{ id: 1, repo: 'api', title: 't', state: 'OPEN', reviewers: [], sourceBranch: 'a', destinationBranch: 'b', updatedAt: at('2026-10-08'), url: '', commits: [{ hash: 'abc1234', message: 'm', date: at('2026-10-06') }, { hash: 'def5678', message: 'm', date: at('2026-10-06') }] }] },
    });
    const hits = hitsInRange(t, { from: '2026-10-01', to: '2026-10-31' }, DEFAULT_ACTIVITY_KINDS);
    expect(summarizeHits(hits)).toEqual([{ kind: 'commit', count: 2, last: '2026-10-06' }, { kind: 'pr', count: 1, last: '2026-10-08' }]);
  });
  it('range limits, kinds limit, and the due date is off by default', () => {
    const t = base({ createdAt: at('2026-10-01'), updatedAt: at('2026-10-10'), dueDate: '2026-10-20' });
    const r = { from: '2026-10-10', to: '2026-10-20' };
    expect(hitsInRange(t, r, DEFAULT_ACTIVITY_KINDS).map((h) => h.kind)).toEqual(['updated']);
    expect(hitsInRange(t, r, ['due']).map((h) => h.kind)).toEqual(['due']);
    expect(hitsInRange(t, { from: '2026-10-01', to: '2026-10-01' }, ['created', 'updated']).map((h) => h.kind)).toEqual(['created']);
    expect(hitsInRange(t, r, [])).toEqual([]);
    expect(DEFAULT_ACTIVITY_KINDS).not.toContain('due');
    expect(ACTIVITY_LABEL.commit).toBe('Commit');
  });
  it('turns an instant into the local calendar day and ignores junk', () => {
    expect(toLocalDate(new Date(2026, 9, 5, 23, 30).toISOString())).toBe('2026-10-05');
    expect(toLocalDate(new Date(2026, 9, 5, 0, 10).toISOString())).toBe('2026-10-05');
    expect(toLocalDate('nonsense')).toBeNull();
    expect(toLocalDate(undefined)).toBeNull();
    expect(localDate(new Date(2026, 9, 5))).toBe('2026-10-05');
  });
});

describe('period filter in the task query', () => {
  const ctx: QueryContext = { statuses: defaultStatuses(), structure: { projects: [], folders: [], lists: [{ id: 'l_inbox', projectId: 'p', name: 'Inbox', order: 0 }] }, today: '2026-10-20', periodStartDay: 14 };
  const tasks = [
    base({ id: 'a', title: 'Aktif di periode', createdAt: at('2026-09-01'), updatedAt: at('2026-10-16'), editedAt: at('2026-10-16') }),
    base({ id: 'b', title: 'Lama', createdAt: at('2026-08-01'), updatedAt: at('2026-08-02') }),
    base({ id: 'c', title: 'Komentar baru', createdAt: at('2026-08-01'), updatedAt: at('2026-08-02'), comments: [{ id: 'c1', body: 'x', createdAt: at('2026-11-01'), source: 'local' }] }),
    base({ id: 'd', title: 'Jatuh tempo saja', createdAt: at('2026-08-01'), updatedAt: at('2026-08-02'), dueDate: '2026-10-25' }),
    base({ id: 'e', title: 'Diarsipkan', archived: true, createdAt: at('2026-10-15'), updatedAt: at('2026-10-15'), editedAt: at('2026-10-15') }),
  ];
  const ids = (q = emptyQuery()) => applyQuery(tasks, q, ctx).map((t) => t.id).sort();

  it('no period: nothing changes', () => {
    expect(ids()).toEqual(['a', 'b', 'c', 'd']);
    expect(periodRange(emptyQuery(), ctx)).toBeNull();
    expect(periodHits(tasks, emptyQuery(), ctx).size).toBe(0);
  });
  it('the cycle from the 14th shows every task with activity in it, nothing else', () => {
    const q = { ...emptyQuery(), period: { mode: 'cycle', offset: 0 } as const };
    expect(periodRange(q, ctx)).toEqual({ from: '2026-10-14', to: '2026-11-13' });
    expect(ids(q)).toEqual(['a', 'c']); // a: edited 16 Oct, c: comment on 1 Nov. d is only due, e is archived.
  });
  it('previous cycle, one day, custom range', () => {
    expect(ids({ ...emptyQuery(), period: { mode: 'cycle', offset: -1 } })).toEqual([]); // 14 Sep to 13 Oct: no task did anything
    expect(ids({ ...emptyQuery(), period: { mode: 'range', from: '2026-08-01', to: '2026-08-02' } })).toEqual(['b', 'c', 'd']);
    expect(ids({ ...emptyQuery(), period: { mode: 'range', from: '2026-09-01', to: '2026-09-01' } })).toEqual(['a']); // created that day
  });
  it('kinds decide what counts (due date on)', () => {
    const q = { ...emptyQuery(), period: { mode: 'cycle', offset: 0 } as const, periodKinds: ['due' as const] };
    expect(ids(q)).toEqual(['d']);
    expect(ids({ ...q, periodKinds: ['due', 'comment'] })).toEqual(['c', 'd']);
    expect(ids({ ...q, periodKinds: [] })).toEqual([]);
  });
  it('a single day', () => {
    expect(ids({ ...emptyQuery(), period: { mode: 'day', date: '2026-10-16' } })).toEqual(['a']);
    expect(ids({ ...emptyQuery(), period: { mode: 'day', date: '2026-10-17' } })).toEqual([]);
  });
  it('combines with the other filters and with archive', () => {
    const q = { ...emptyQuery(), period: { mode: 'cycle', offset: 0 } as const, search: 'komentar' };
    expect(ids(q)).toEqual(['c']);
    expect(ids({ ...emptyQuery(), period: { mode: 'cycle', offset: 0 }, archived: 'show' })).toEqual(['a', 'c', 'e']);
  });
  it('periodHits explains why a task is listed', () => {
    const q = { ...emptyQuery(), period: { mode: 'cycle', offset: 0 } as const };
    const hits = periodHits(tasks, q, ctx);
    expect([...hits.keys()].sort()).toEqual(['a', 'c', 'e']);
    expect(hits.get('a')).toEqual([{ kind: 'updated', date: '2026-10-16' }]);
  });
});

describe('what the store and Jira mapping record for activity', () => {
  let dir: string;
  beforeEach(() => {
    dir = workspaceTmp('task-period-');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('editedAt moves on the user changes only', async () => {
    const s = new TaskStore(dir);
    const t = await s.createTask({ title: 'A' });
    expect(t.editedAt).toBe(t.createdAt);
    await new Promise((r) => setTimeout(r, 5));
    const u = await s.updateTask(t.id, { priority: 'high' });
    expect(u.editedAt! > t.editedAt!).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    const c = await s.addComment(t.id, 'halo');
    const after = await s.getTask(t.id);
    expect(after.editedAt! >= c.createdAt).toBe(true);
    await new Promise((r) => setTimeout(r, 5));
    const m = await s.moveTask(t.id, { rank: 9 });
    expect(m.editedAt! > after.editedAt!).toBe(true);
  });
  it('maps Jira created and updated to ISO instants and ignores junk', () => {
    const raw = issueJson({ key: 'PRJ-1', summary: 's', status: { id: '1', name: 'A', category: 'new' }, created: '2026-09-10T08:00:00.000+0700', updated: '2026-10-02T09:30:00.000+0700' });
    const snap = mapIssue(raw, 'https://x.atlassian.net', 'now')!;
    expect(snap.createdAt).toBe('2026-09-10T01:00:00.000Z');
    expect(snap.updatedAt).toBe('2026-10-02T02:30:00.000Z');
    const junk = issueJson({ key: 'PRJ-2', summary: 's', status: { id: '1', name: 'A', category: 'new' }, created: 'kemarin', updated: '' });
    const s2 = mapIssue(junk, 'https://x.atlassian.net', 'now')!;
    expect(s2.createdAt).toBeUndefined();
    expect(s2.updatedAt).toBeUndefined();
  });
});
