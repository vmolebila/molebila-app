import { addDays, isDone, type NotificationKind, type Status, type Task, type TaskSettings } from '../../shared/task.js';

export interface ReminderCandidate {
  key: string;
  kind: NotificationKind;
  taskId: string;
  title: string;
  message: string;
}

const taskName = (t: Task): string => (t.jira ? `${t.jira.key} ${t.title}` : t.title);

/**
 * Pure: which due-soon / overdue notifications a task set deserves on `today` (R9).
 * Done and archived tasks never produce one. The key contains the due date, so editing the
 * due date yields a new notification while a reload yields none.
 */
export function computeReminders(tasks: Task[], statuses: Status[], today: string, settings: TaskSettings): ReminderCandidate[] {
  const { kinds, dueSoonDays } = settings.notifications;
  const limit = addDays(today, dueSoonDays);
  const out: ReminderCandidate[] = [];
  for (const t of tasks) {
    if (!t.dueDate || t.archived || isDone(t, statuses)) continue;
    if (t.dueDate < today) {
      if (kinds.overdue) {
        out.push({ key: `overdue:${t.id}:${t.dueDate}`, kind: 'overdue', taskId: t.id, title: 'Task terlambat', message: `${taskName(t)} (jatuh tempo ${t.dueDate})` });
      }
    } else if (t.dueDate <= limit) {
      if (kinds['due-soon']) {
        const when = t.dueDate === today ? 'hari ini' : t.dueDate;
        out.push({ key: `due-soon:${t.id}:${t.dueDate}`, kind: 'due-soon', taskId: t.id, title: 'Segera jatuh tempo', message: `${taskName(t)} (${when})` });
      }
    }
  }
  return out;
}
