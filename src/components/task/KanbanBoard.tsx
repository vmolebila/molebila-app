import { useMemo, useRef, useState } from 'react';
import { LIMITS, type Status, type Task } from '../../../shared/task';
import { boardColumns, columnOf, inScope, rankBetween, resolveDrop, type BoardColumn, type BoardScope } from '../../../shared/taskQuery';
import type { ActivityHit } from '../../../shared/taskActivityDates';
import TaskCard from './TaskCard';

export interface BoardCommit {
  task: Task;
  statusId?: string;
  /** New ranks to store (one entry normally, the whole column after a renumber). */
  ranks: { id: string; rank: number }[];
}

type Kbd = { taskId: string; col: number; index: number };

export default function KanbanBoard({
  tasks,
  all,
  statuses,
  scope,
  today,
  onOpen,
  onCommit,
  onReject,
  hits,
}: {
  tasks: Task[];
  all: Task[];
  statuses: Status[];
  scope: BoardScope;
  today: string;
  onOpen: (id: string) => void;
  onCommit: (c: BoardCommit) => void;
  onReject: (message: string) => void;
  hits?: Map<string, ActivityHit[]>;
}) {
  const columns = useMemo(() => boardColumns(scope, statuses), [scope, statuses]);
  const byColumn = useMemo(() => {
    const m = new Map<string, Task[]>(columns.map((c) => [c.id, []]));
    for (const t of tasks) {
      if (!inScope(t, scope)) continue;
      const id = columnOf(t, scope, statuses);
      if (id && m.has(id)) m.get(id)!.push(t);
    }
    // Cards are always in manual order (rank), whatever sort the list view uses.
    for (const list of m.values()) list.sort((a, b) => a.rank - b.rank || a.createdAt.localeCompare(b.createdAt));
    return m;
  }, [tasks, columns, scope, statuses]);

  const [dragId, setDragId] = useState<string | null>(null);
  const [hint, setHint] = useState<{ col: string; index: number } | null>(null);
  const [kbd, setKbd] = useState<Kbd | null>(null);
  const [announce, setAnnounce] = useState('');
  const colRefs = useRef(new Map<string, HTMLDivElement>());

  const commit = (task: Task, column: BoardColumn, index: number) => {
    const res = resolveDrop(task, column, scope, statuses);
    if (res.rejected) {
      onReject(res.rejected);
      return;
    }
    const others = (byColumn.get(column.id) ?? []).filter((t) => t.id !== task.id);
    const at = Math.max(0, Math.min(index, others.length));
    const rank = rankBetween(others[at - 1]?.rank, others[at]?.rank);
    let ranks: { id: string; rank: number }[];
    if (rank === null) {
      const order = [...others.slice(0, at), task, ...others.slice(at)];
      ranks = order.map((t, i) => ({ id: t.id, rank: (i + 1) * LIMITS.rankStep }));
    } else {
      ranks = [{ id: task.id, rank }];
    }
    onCommit({ task, ...(res.statusId ? { statusId: res.statusId } : {}), ranks });
  };

  const dropIndexAt = (colId: string, clientY: number): number => {
    const el = colRefs.current.get(colId);
    if (!el) return 0;
    const cards = [...el.querySelectorAll<HTMLElement>('[data-task-card-wrap]')].filter((c) => c.dataset.taskCardWrap !== dragId);
    let i = 0;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) break;
      i++;
    }
    return i;
  };

  const onCardKey = (e: React.KeyboardEvent, task: Task, colIdx: number, idxInCol: number) => {
    if (kbd && kbd.taskId === task.id) {
      const col = columns[kbd.col];
      const countIn = (c: number) => (byColumn.get(columns[c].id) ?? []).filter((t) => t.id !== task.id).length;
      const move = (next: Kbd) => {
        setKbd(next);
        setAnnounce(`Kolom ${columns[next.col].name}, posisi ${next.index + 1} dari ${countIn(next.col) + 1}`);
      };
      if (e.key === 'ArrowRight' && kbd.col < columns.length - 1) {
        e.preventDefault();
        move({ taskId: task.id, col: kbd.col + 1, index: countIn(kbd.col + 1) });
      } else if (e.key === 'ArrowLeft' && kbd.col > 0) {
        e.preventDefault();
        move({ taskId: task.id, col: kbd.col - 1, index: countIn(kbd.col - 1) });
      } else if (e.key === 'ArrowUp' && kbd.index > 0) {
        e.preventDefault();
        move({ ...kbd, index: kbd.index - 1 });
      } else if (e.key === 'ArrowDown' && kbd.index < countIn(kbd.col)) {
        e.preventDefault();
        move({ ...kbd, index: kbd.index + 1 });
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        commit(task, col, kbd.index);
        setKbd(null);
        setAnnounce(`Task dipindahkan ke ${col.name}`);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setKbd(null);
        setAnnounce('Pemindahan dibatalkan');
      }
      return;
    }
    if (e.key === ' ') {
      e.preventDefault();
      setKbd({ taskId: task.id, col: colIdx, index: idxInCol });
      setAnnounce(`Task diambil. Gunakan tombol panah untuk memilih kolom dan posisi, Enter untuk menaruh, Escape untuk batal.`);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onOpen(task.id);
    }
  };

  if (columns.length === 0) {
    return <div className="flex h-full items-center justify-center p-8 text-sm text-on-surface-variant">Tidak ada status untuk ditampilkan sebagai kolom.</div>;
  }

  return (
    <div className="flex h-full gap-3 overflow-x-auto p-3 pm-scroll" data-testid="kanban">
      <div className="sr-only" aria-live="assertive" data-testid="kanban-live">
        {announce}
      </div>
      {columns.map((col, colIdx) => {
        const cards = byColumn.get(col.id) ?? [];
        const activeId = dragId ?? kbd?.taskId ?? null;
        const target: number | null = dragId ? (hint?.col === col.id ? hint.index : null) : kbd && kbd.col === colIdx ? kbd.index : null;
        let pending = 0;
        return (
          <section key={col.id} aria-label={`Kolom ${col.name}`} data-testid="kanban-col" data-col-id={col.id} className="flex w-72 shrink-0 flex-col rounded-xl border border-outline-variant bg-surface-container">
            <header className="flex items-center gap-2 border-b border-outline-variant px-3 py-2">
              <span className="h-2 w-2 rounded-full" style={{ background: col.color ?? '#94a3b8' }} aria-hidden="true" />
              <h3 className="truncate text-xs font-bold uppercase tracking-wider text-on-surface">{col.name}</h3>
              <span className="ml-auto rounded bg-surface-high px-1.5 text-[11px] text-on-surface-variant" data-testid="kanban-count">
                {cards.length}
              </span>
            </header>
            <div
              ref={(el) => {
                if (el) colRefs.current.set(col.id, el);
                else colRefs.current.delete(col.id);
              }}
              className="flex min-h-[4rem] flex-1 flex-col gap-2 overflow-y-auto p-2 pm-scroll"
              onDragOver={(e) => {
                if (!dragId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const index = dropIndexAt(col.id, e.clientY);
                setHint((h) => (h && h.col === col.id && h.index === index ? h : { col: col.id, index }));
              }}
              onDrop={(e) => {
                e.preventDefault();
                const id = dragId ?? e.dataTransfer.getData('text/plain');
                const task = all.find((t) => t.id === id);
                const index = dropIndexAt(col.id, e.clientY);
                setDragId(null);
                setHint(null);
                if (task) commit(task, col, index);
              }}
            >
              {cards.length === 0 && <div className="rounded border border-dashed border-outline-variant p-3 text-center text-[11px] text-muted">Kosong</div>}
              {cards.map((t) => {
                const isActive = t.id === activeId;
                const pos = isActive ? -1 : pending++;
                return (
                  <div key={t.id} data-task-card-wrap={t.id}>
                    {target !== null && pos === target && <div className="mb-2 h-0.5 rounded bg-primary-container" aria-hidden="true" />}
                    <TaskCard
                      task={t}
                      all={all}
                      statuses={statuses}
                      today={today}
                      onOpen={onOpen}
                      dragging={dragId === t.id}
                      picked={kbd?.taskId === t.id}
                      hits={hits?.get(t.id)}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', t.id);
                        setDragId(t.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setHint(null);
                      }}
                      onKeyDown={(e) => onCardKey(e, t, colIdx, cards.indexOf(t))}
                      onBlur={() => kbd?.taskId === t.id && setKbd(null)}
                    />
                  </div>
                );
              })}
              {target !== null && target >= pending && <div className="h-0.5 rounded bg-primary-container" aria-hidden="true" />}
            </div>
          </section>
        );
      })}
    </div>
  );
}
