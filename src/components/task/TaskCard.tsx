import type { HTMLAttributes } from 'react';
import { isDone, statusById, type Status, type Task } from '../../../shared/task';
import { ACTIVITY_LABEL, summarizeHits, type ActivityHit } from '../../../shared/taskActivityDates';
import { assigneeOf, checklistStats, dueBucket, subtaskStats } from '../../../shared/taskQuery';
import { PR_STATE_LABEL, PR_STATE_STYLE } from './TaskDrawer';
import { Avatar, Chip, PriorityIcon, fmtDate } from './ui';

export function priorityText(t: Task): string | undefined {
  return t.jira?.priorityName;
}

export function DueDate({ task, statuses, today }: { task: Task; statuses: Status[]; today: string }) {
  if (!task.dueDate) return null;
  const overdue = dueBucket(task, statuses, today) === 'overdue';
  return (
    <span className={`inline-flex items-center gap-1 text-[11px] ${overdue ? 'font-semibold text-error' : 'text-on-surface-variant'}`} data-testid="due" title={task.dueDate}>
      <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M3 10h18M8 3v4M16 3v4" />
      </svg>
      {fmtDate(task.dueDate)}
      {overdue && <span> · terlambat</span>}
    </span>
  );
}

/** Jira-style card used on the kanban board. */
export default function TaskCard({
  task,
  all,
  statuses,
  today,
  onOpen,
  dragging,
  picked,
  hits,
  ...rest
}: {
  task: Task;
  all: Task[];
  statuses: Status[];
  today: string;
  onOpen: (id: string) => void;
  dragging?: boolean;
  picked?: boolean;
  /** Activity inside the period filter, when one is set. */
  hits?: ActivityHit[];
} & Omit<HTMLAttributes<HTMLDivElement>, 'onClick'>) {
  const chk = checklistStats(task);
  const sub = subtaskStats(task, all, statuses);
  const who = assigneeOf(task);
  const parent = task.parentId ? all.find((t) => t.id === task.parentId) : undefined;
  const labels = [...task.labels, ...(task.jira?.labels ?? [])];
  const done = isDone(task, statuses);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid="task-card"
      data-task-id={task.id}
      aria-label={`${task.jira?.key ?? 'Task lokal'}: ${task.title}. Tekan Enter untuk membuka, Spasi untuk memindahkan.`}
      onClick={() => onOpen(task.id)}
      className={`cursor-pointer rounded-lg border bg-surface-container p-2.5 text-left text-sm shadow-sm transition hover:border-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        picked ? 'border-accent ring-2 ring-accent' : 'border-outline-variant'
      } ${dragging ? 'opacity-40' : ''}`}
      {...rest}
    >
      {parent && <div className="mb-1 truncate text-[11px] text-on-surface-variant">↳ {parent.title}</div>}
      <div className={`line-clamp-2 break-words text-[13px] ${done ? 'text-on-surface-variant line-through' : 'text-on-surface'}`}>{task.title}</div>
      {labels.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {task.jira?.labels.map((l) => (
            <Chip key={`j${l}`} tone="jira">
              {l}
            </Chip>
          ))}
          {task.labels.map((l) => (
            <Chip key={l}>{l}</Chip>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-2">
        <span className="font-mono text-[11px] text-on-surface-variant" data-testid="task-key">
          {task.jira?.key ?? 'LOKAL'}
        </span>
        <PriorityIcon priority={task.priority} label={priorityText(task)} />
        {chk.total > 0 && (
          <span className="text-[11px] text-on-surface-variant" title="Checklist">
            ☑ {chk.done}/{chk.total}
          </span>
        )}
        {sub.total > 0 && (
          <span className="text-[11px] text-on-surface-variant" title="Subtask">
            ⧉ {sub.done}/{sub.total}
          </span>
        )}
        {task.bitbucket && task.bitbucket.prs.length > 0 && (() => {
          // The most relevant PR state: an open one first, then merged, then the rest.
          const st = (['OPEN', 'MERGED', 'DECLINED', 'SUPERSEDED'] as const).find((s) => task.bitbucket!.prs.some((p) => p.state === s))!;
          return (
            <span className={`rounded px-1 text-[11px] ${PR_STATE_STYLE[st]}`} title={`${task.bitbucket!.prs.length} pull request`} data-testid="pr-badge">
              PR {PR_STATE_LABEL[st]}
              {task.bitbucket!.prs.length > 1 ? ` +${task.bitbucket!.prs.length - 1}` : ''}
            </span>
          );
        })()}
        <span className="ml-auto">{who && <Avatar name={who} url={task.jira?.assignee?.avatarUrl} />}</span>
      </div>
      {task.dueDate && (
        <div className="mt-1.5">
          <DueDate task={task} statuses={statuses} today={today} />
        </div>
      )}
      {hits && hits.length > 0 && (
        <div className="mt-1.5 text-[11px] text-accent/80" data-testid="card-hits">
          Aktivitas: {summarizeHits(hits).map((h) => `${ACTIVITY_LABEL[h.kind]}${h.count > 1 ? ` ×${h.count}` : ''}`).join(' · ')}
        </div>
      )}
    </div>
  );
}

export const statusName = (statuses: Status[], id: string) => statusById(statuses, id)?.name ?? '';
