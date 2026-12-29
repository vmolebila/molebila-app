import { useMemo, useState } from 'react';
import { isDone, type Status, type Task } from '../../../shared/task';
import { addMonths, monthGrid, monthLabel, weekdayLabels } from '../../../shared/taskCalendar';
import { dueBucket } from '../../../shared/taskQuery';
import { Dialog, btn } from './ui';

const MAX_CHIPS = 3;

function Chip({ task, statuses, today, onOpen, draggable }: { task: Task; statuses: Status[]; today: string; onOpen: (id: string) => void; draggable: boolean }) {
  const done = isDone(task, statuses);
  const overdue = dueBucket(task, statuses, today) === 'overdue';
  return (
    <button
      type="button"
      data-testid="cal-chip"
      data-task-id={task.id}
      draggable={draggable}
      title={`${task.jira?.key ?? 'Lokal'}: ${task.title}${draggable ? '' : ' (dikelola Jira)'}`}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(task.id);
      }}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', task.id);
      }}
      className={`block w-full truncate rounded px-1.5 py-0.5 text-left text-[11px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-neon-cyan ${
        done ? 'bg-success/15 text-slate-500 line-through' : overdue ? 'bg-error/20 text-error' : task.jira ? 'bg-accent/15 text-accent' : 'bg-white/10 text-slate-200'
      }`}
    >
      {overdue && <span aria-hidden="true">! </span>}
      {task.jira && <span className="font-mono text-[9px] opacity-70">{task.jira.key} </span>}
      {task.title}
    </button>
  );
}

/** Month view (R6.4). Local tasks can be dragged to another day to change their due date. Jira tasks are shown but fixed. */
export default function CalendarView({
  tasks,
  statuses,
  today,
  weekStart,
  onOpen,
  onDue,
  onReject,
}: {
  tasks: Task[];
  statuses: Status[];
  today: string;
  weekStart: 0 | 1;
  onOpen: (id: string) => void;
  onDue: (task: Task, date: string) => void;
  onReject: (message: string) => void;
}) {
  const [ym, setYm] = useState(() => ({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 }));
  const [over, setOver] = useState<string | null>(null);
  const [more, setMore] = useState<string | null>(null);
  const grid = useMemo(() => monthGrid(ym.year, ym.month, weekStart), [ym, weekStart]);
  const byDay = useMemo(() => {
    const m = new Map<string, Task[]>();
    for (const t of tasks) if (t.dueDate) (m.get(t.dueDate) ?? m.set(t.dueDate, []).get(t.dueDate)!).push(t);
    return m;
  }, [tasks]);
  const undated = useMemo(() => tasks.filter((t) => !t.dueDate), [tasks]);

  const drop = (e: React.DragEvent, date: string) => {
    e.preventDefault();
    setOver(null);
    const task = tasks.find((t) => t.id === e.dataTransfer.getData('text/plain'));
    if (!task || task.dueDate === date) return;
    if (task.jira) {
      onReject('Tanggal jatuh tempo task Jira dikelola Jira.');
      return;
    }
    onDue(task, date);
  };

  const shift = (d: number) => setYm((c) => addMonths(c.year, c.month, d));

  return (
    <div className="flex h-full min-h-0" data-testid="calendar">
      <div className="flex min-w-0 flex-1 flex-col p-3">
        <div className="mb-2 flex items-center gap-2">
          <button type="button" className={btn} aria-label="Bulan sebelumnya" data-testid="cal-prev" onClick={() => shift(-1)}>
            ←
          </button>
          <h2 className="min-w-[10rem] text-center font-display text-sm font-bold tracking-wider text-white" data-testid="cal-title" aria-live="polite">
            {monthLabel(ym.year, ym.month)}
          </h2>
          <button type="button" className={btn} aria-label="Bulan berikutnya" data-testid="cal-next" onClick={() => shift(1)}>
            →
          </button>
          <button type="button" className={btn} data-testid="cal-today" onClick={() => setYm({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) - 1 })}>
            Hari ini
          </button>
        </div>
        <div className="grid flex-1 grid-cols-7 grid-rows-[auto_repeat(6,minmax(0,1fr))] overflow-hidden rounded-lg border border-white/10" role="grid" aria-label={monthLabel(ym.year, ym.month)}>
          {weekdayLabels(weekStart).map((d) => (
            <div key={d} role="columnheader" className="border-b border-white/10 bg-white/[0.03] py-1 text-center text-[10px] uppercase tracking-widest text-slate-500">
              {d}
            </div>
          ))}
          {grid.map((date) => {
            const inMonth = Number(date.slice(5, 7)) - 1 === ym.month;
            const items = byDay.get(date) ?? [];
            const isToday = date === today;
            return (
              <div
                key={date}
                role="gridcell"
                data-testid="cal-day"
                data-date={date}
                aria-label={`${date}, ${items.length} task`}
                className={`flex min-h-0 flex-col gap-0.5 overflow-hidden border-b border-r border-white/5 p-1 ${inMonth ? '' : 'bg-black/20 opacity-60'} ${over === date ? 'bg-neon-cyan/10 ring-1 ring-inset ring-neon-cyan' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(date);
                }}
                onDragLeave={() => setOver((o) => (o === date ? null : o))}
                onDrop={(e) => drop(e, date)}
              >
                <span className={`self-end text-[11px] ${isToday ? 'rounded-full bg-neon-cyan px-1.5 font-bold text-black' : 'text-slate-400'}`}>{Number(date.slice(8))}</span>
                {items.slice(0, MAX_CHIPS).map((t) => (
                  <Chip key={t.id} task={t} statuses={statuses} today={today} onOpen={onOpen} draggable={!t.jira} />
                ))}
                {items.length > MAX_CHIPS && (
                  <button type="button" className="text-left text-[10px] text-neon-cyan hover:underline" onClick={() => setMore(date)}>
                    +{items.length - MAX_CHIPS} lagi
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <aside className="hidden w-60 shrink-0 flex-col border-l border-white/10 p-3 lg:flex" aria-label="Task tanpa tanggal" data-testid="cal-undated">
        <h3 className="mb-2 text-[10px] uppercase tracking-widest text-slate-500">Tanpa tanggal ({undated.length})</h3>
        <div className="flex-1 space-y-1 overflow-auto pm-scroll">
          {undated.length === 0 && <p className="text-xs text-slate-600">Semua task punya tanggal.</p>}
          {undated.map((t) => (
            <Chip key={t.id} task={t} statuses={statuses} today={today} onOpen={onOpen} draggable={!t.jira} />
          ))}
        </div>
        <p className="mt-2 text-[10px] text-slate-600">Seret task lokal ke sebuah hari untuk mengatur jatuh tempo.</p>
      </aside>
      {more && (
        <Dialog title={`Task pada ${more}`} onClose={() => setMore(null)}>
          <ul className="space-y-1">
            {(byDay.get(more) ?? []).map((t) => (
              <li key={t.id}>
                <Chip
                  task={t}
                  statuses={statuses}
                  today={today}
                  draggable={false}
                  onOpen={(id) => {
                    setMore(null);
                    onOpen(id);
                  }}
                />
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
