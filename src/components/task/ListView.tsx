import { useEffect, useMemo, useRef, useState } from 'react';
import { firstStatusOf, isDone, statusById, type Status, type Task } from '../../../shared/task';
import { ACTIVITY_LABEL, summarizeHits, type ActivityHit } from '../../../shared/taskActivityDates';
import { shortDateLabel } from '../../../shared/taskPeriod';
import { assigneeOf, checklistStats, subtaskStats, type TaskGroup } from '../../../shared/taskQuery';
import { DueDate, priorityText } from './TaskCard';
import { Avatar, Chip, PriorityIcon, StatusBadge } from './ui';

const ROW_H = 40;
const WINDOW_AT = 300;
const COLS = '28px 84px minmax(220px,1fr) 130px 96px 140px 170px 180px';

type Row = { kind: 'group'; key: string; label: string; count: number } | { kind: 'task'; key: string; task: Task };

export default function ListView({
  groups,
  all,
  statuses,
  today,
  onOpen,
  onToggleDone,
  showGroupHeaders,
  hits,
  emptyText,
}: {
  groups: TaskGroup[];
  all: Task[];
  statuses: Status[];
  today: string;
  onOpen: (id: string) => void;
  onToggleDone: (task: Task) => void;
  showGroupHeaders: boolean;
  /** Activity inside the period filter. When given, an "Aktivitas" column shows why each task is listed. */
  hits?: Map<string, ActivityHit[]>;
  emptyText?: string;
}) {
  const cols = COLS;
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const g of groups) {
      if (showGroupHeaders) out.push({ kind: 'group', key: `g:${g.key}`, label: g.label, count: g.tasks.length });
      for (const t of g.tasks) out.push({ kind: 'task', key: `${g.key}:${t.id}`, task: t });
    }
    return out;
  }, [groups, showGroupHeaders]);

  const scroller = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const windowed = rows.length > WINDOW_AT;
  useEffect(() => {
    const el = scroller.current;
    if (!el || !windowed) return;
    const measure = () => setHeight(el.clientHeight || 600);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [windowed]);

  const taskCount = rows.filter((r) => r.kind === 'task').length;
  if (taskCount === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-on-surface-variant" data-testid="empty-state">
        {emptyText ?? (
          <>
            Belum ada task di tampilan ini. Tekan <kbd className="mx-1 rounded border border-outline px-1.5 font-mono text-xs text-on-surface">N</kbd> untuk membuat task.
          </>
        )}
      </div>
    );
  }

  const start = windowed ? Math.max(0, Math.floor(top / ROW_H) - 8) : 0;
  const end = windowed ? Math.min(rows.length, Math.ceil((top + height) / ROW_H) + 8) : rows.length;

  return (
    <div ref={scroller} className="h-full overflow-auto pm-scroll" onScroll={windowed ? (e) => setTop(e.currentTarget.scrollTop) : undefined} data-testid="list-view" data-windowed={windowed}>
      <div className="min-w-[950px]" role="table" aria-label="Daftar task" aria-rowcount={rows.length}>
        <div role="row" className="sticky top-0 z-10 grid items-center gap-2 border-b border-outline-variant bg-surface-low px-3 py-1.5 text-[11px] uppercase tracking-widest text-on-surface-variant" style={{ gridTemplateColumns: cols }}>
          <span role="columnheader" aria-label="Selesai" />
          <span role="columnheader">Key</span>
          <span role="columnheader">Judul</span>
          <span role="columnheader">Status</span>
          <span role="columnheader">Prioritas</span>
          <span role="columnheader">Assignee</span>
          <span role="columnheader">Jatuh tempo</span>
          <span role="columnheader">Label</span>
        </div>
        <div style={windowed ? { height: rows.length * ROW_H, position: 'relative' } : undefined}>
          {rows.slice(start, end).map((r, i) => {
            const style = windowed ? { position: 'absolute' as const, top: (start + i) * ROW_H, left: 0, right: 0, height: ROW_H } : { minHeight: ROW_H };
            if (r.kind === 'group') {
              return (
                <div key={r.key} role="row" className="flex items-center gap-2 border-b border-outline-variant/60 bg-surface-container px-3 text-xs font-semibold text-on-surface" style={style}>
                  {r.label}
                  <span className="rounded bg-surface-high px-1.5 text-[11px] text-on-surface-variant">{r.count}</span>
                </div>
              );
            }
            const t = r.task;
            const done = isDone(t, statuses);
            const who = assigneeOf(t);
            const chk = checklistStats(t);
            const sub = subtaskStats(t, all, statuses);
            const locked = Boolean(t.jira);
            return (
              <div
                key={r.key}
                role="row"
                data-testid="task-row"
                data-task-id={t.id}
                className="grid cursor-pointer items-center gap-2 border-b border-outline-variant/60 px-3 text-[13px] hover:bg-surface-container focus-within:bg-surface-container"
                style={{ ...style, gridTemplateColumns: cols }}
                onClick={() => onOpen(t.id)}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', t.id);
                }}
              >
                <span role="cell" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={locked ? `Status ${t.title} dikelola Jira` : done ? `Tandai ${t.title} belum selesai` : `Tandai ${t.title} selesai`}
                    disabled={locked || !firstStatusOf(statuses, 'done')}
                    checked={done}
                    onChange={() => onToggleDone(t)}
                    className="h-3.5 w-3.5 accent-cyan-400"
                  />
                </span>
                <span role="cell" className="truncate font-mono text-[11px] text-on-surface-variant">
                  {t.jira?.key ?? 'LOKAL'}
                </span>
                <span role="cell" className="min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(t.id);
                    }}
                    className={`block max-w-full truncate text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${done ? 'text-on-surface-variant line-through' : 'text-on-surface'}`}
                  >
                    {t.parentId && <span className="text-on-surface-variant">↳ </span>}
                    {t.title}
                  </button>
                  {(chk.total > 0 || sub.total > 0) && (
                    <span className="ml-0 block text-[11px] text-on-surface-variant">
                      {chk.total > 0 && `☑ ${chk.done}/${chk.total}  `}
                      {sub.total > 0 && `⧉ ${sub.done}/${sub.total}`}
                    </span>
                  )}
                  {hits && hits.has(t.id) && (
                    <span className="mt-0.5 flex flex-wrap gap-1" data-testid="row-hits">
                      {summarizeHits(hits.get(t.id) ?? []).map((h) => (
                        <span key={h.kind} className="rounded bg-accent/10 px-1.5 text-[11px] leading-4 text-accent" title={`${ACTIVITY_LABEL[h.kind]}: terakhir ${h.last}`}>
                          {ACTIVITY_LABEL[h.kind]}
                          {h.count > 1 ? ` ×${h.count}` : ''} · {shortDateLabel(h.last)}
                        </span>
                      ))}
                    </span>
                  )}
                </span>
                <span role="cell">
                  <StatusBadge status={statusById(statuses, t.statusId)} />
                </span>
                <span role="cell">
                  <PriorityIcon priority={t.priority} label={priorityText(t)} withText />
                </span>
                <span role="cell" className="flex min-w-0 items-center gap-1.5 text-xs text-on-surface-variant">
                  {who ? (
                    <>
                      <Avatar name={who} url={t.jira?.assignee?.avatarUrl} />
                      <span className="truncate">{who}</span>
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </span>
                <span role="cell">
                  <DueDate task={t} statuses={statuses} today={today} />
                </span>
                <span role="cell" className="flex min-w-0 flex-wrap gap-1 overflow-hidden">
                  {(t.jira?.labels ?? []).map((l) => (
                    <Chip key={`j${l}`} tone="jira">
                      {l}
                    </Chip>
                  ))}
                  {t.labels.map((l) => (
                    <Chip key={l}>{l}</Chip>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
