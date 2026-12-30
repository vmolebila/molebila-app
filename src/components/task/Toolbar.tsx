import { useEffect, useState, type RefObject } from 'react';
import { CATEGORIES, CATEGORY_LABEL, PRIORITIES, PRIORITY_LABEL, type Category, type Priority, type Status, type TaskView } from '../../../shared/task';
import { emptyQuery, type BoardScope, type DueFilter, type GroupBy, type SortKey, type TaskQuery } from '../../../shared/taskQuery';
import { DEFAULT_ACTIVITY_KINDS } from '../../../shared/taskActivityDates';
import { specLabel } from '../../../shared/taskPeriod';
import PeriodPanel from './PeriodPanel';
import { btn, field } from './ui';

export interface ScopeOption {
  value: string;
  label: string;
  scope: BoardScope;
}

const SORTS: [SortKey, string][] = [
  ['rank', 'Urutan manual'],
  ['due', 'Jatuh tempo'],
  ['priority', 'Prioritas'],
  ['created', 'Dibuat'],
  ['updated', 'Diubah'],
  ['title', 'Judul'],
];
const GROUPS: [GroupBy, string][] = [
  ['none', 'Tanpa grup'],
  ['status', 'Status'],
  ['priority', 'Prioritas'],
  ['assignee', 'Assignee'],
  ['list', 'List'],
  ['label', 'Label'],
  ['due', 'Jatuh tempo'],
];
const DUES: [DueFilter, string][] = [
  ['any', 'Semua tanggal'],
  ['overdue', 'Terlambat'],
  ['today', 'Hari ini'],
  ['week', '7 hari ke depan'],
  ['none', 'Tanpa tanggal'],
];

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

function Chips<T extends string>({ label, values, selected, render, onToggle }: { label: string; values: T[]; selected: T[]; render: (v: T) => string; onToggle: (v: T) => void }) {
  if (!values.length) return null;
  return (
    <fieldset className="flex flex-wrap items-center gap-1">
      <legend className="sr-only">{label}</legend>
      <span className="mr-1 text-[11px] uppercase tracking-widest text-on-surface-variant" aria-hidden="true">
        {label}
      </span>
      {values.map((v) => {
        const on = selected.includes(v);
        return (
          <button
            key={v}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(v)}
            className={`rounded-full border px-2 py-0.5 text-[11px] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${on ? 'border-accent/60 bg-accent/15 text-accent' : 'border-outline-variant text-on-surface-variant hover:text-on-surface'}`}
          >
            {render(v)}
          </button>
        );
      })}
    </fieldset>
  );
}

export default function Toolbar({
  query,
  onQuery,
  groupBy,
  onGroupBy,
  view,
  onView,
  scopes,
  scopeValue,
  onScope,
  assignees,
  labels,
  statuses,
  searchRef,
  shown,
  total,
  onNew,
  onCsv,
  today,
  periodStartDay,
}: {
  query: TaskQuery;
  onQuery: (q: TaskQuery) => void;
  groupBy: GroupBy;
  onGroupBy: (g: GroupBy) => void;
  view: TaskView;
  onView: (v: TaskView) => void;
  scopes: ScopeOption[];
  scopeValue: string;
  onScope: (v: string) => void;
  assignees: string[];
  labels: string[];
  statuses: Status[];
  searchRef: RefObject<HTMLInputElement | null>;
  shown: number;
  total: number;
  onNew: () => void;
  onCsv: () => void;
  today: string;
  periodStartDay: number;
}) {
  const [text, setText] = useState(query.search);
  const [open, setOpen] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  // Debounce typing (200 ms), but follow outside changes such as "Reset".
  useEffect(() => setText(query.search), [query.search]);
  useEffect(() => {
    if (text === query.search) return;
    const id = window.setTimeout(() => onQuery({ ...query, search: text }), 200);
    return () => window.clearTimeout(id);
  }, [text, query, onQuery]);

  const set = (patch: Partial<TaskQuery>) => onQuery({ ...query, ...patch });
  const active =
    query.statusIds.length + query.categories.length + query.priorities.length + query.assignees.length + query.labels.length + (query.source !== 'all' ? 1 : 0) + (query.due !== 'any' ? 1 : 0) + (query.archived !== 'hide' ? 1 : 0) + (query.period ? 1 : 0);

  return (
    <div className="shrink-0 rounded-[10px] border border-outline-variant bg-surface-lowest px-4 py-3" data-testid="toolbar">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Tampilan" className="flex overflow-hidden rounded-lg border border-outline-variant">
          {(
            [
              ['list', 'List'],
              ['board', 'Board'],
              ['calendar', 'Kalender'],
            ] as [TaskView, string][]
          ).map(([v, l]) => (
            <button
              key={v}
              role="tab"
              type="button"
              aria-selected={view === v}
              data-testid={`view-${v}`}
              onClick={() => onView(v)}
              className={`px-3 py-1 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${view === v ? 'bg-accent/15 text-accent' : 'text-on-surface-variant hover:text-on-surface'}`}
            >
              {l}
            </button>
          ))}
        </div>
        <input
          ref={searchRef}
          type="search"
          data-testid="search"
          aria-label="Cari task"
          placeholder="Cari task ( / )"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={`${field} w-56`}
        />
        <button type="button" data-testid="filter-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${btn} ${active ? 'border-accent/50 text-accent' : ''}`}>
          Filter{active ? ` (${active})` : ''}
        </button>
        <button type="button" data-testid="period-toggle" aria-expanded={periodOpen} onClick={() => setPeriodOpen((o) => !o)} className={`${btn} ${query.period ? 'border-accent/50 text-accent' : ''}`}>
          Periode
        </button>
        {query.period && (
          <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent/10 py-0.5 pl-2.5 pr-1 text-[11px] text-accent" data-testid="period-chip">
            {specLabel(query.period, today, periodStartDay)}
            <button type="button" aria-label="Hapus filter periode" data-testid="period-chip-clear" className="rounded-full px-1.5 hover:bg-surface-high focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent" onClick={() => set({ period: null, periodKinds: [...DEFAULT_ACTIVITY_KINDS] })}>
              ×
            </button>
          </span>
        )}
        {view !== 'calendar' && (
        <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
          Urut
          <select aria-label="Urutkan" data-testid="sort-key" className={field} value={query.sort.key} onChange={(e) => set({ sort: { ...query.sort, key: e.target.value as SortKey } })}>
            {SORTS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        )}
        {view !== 'calendar' && (
          <button type="button" className={btn} aria-label={query.sort.dir === 'asc' ? 'Urutan naik' : 'Urutan turun'} data-testid="sort-dir" onClick={() => set({ sort: { ...query.sort, dir: query.sort.dir === 'asc' ? 'desc' : 'asc' } })}>
            {query.sort.dir === 'asc' ? '↑' : '↓'}
          </button>
        )}
        {view === 'list' && (
          <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
            Grup
            <select aria-label="Kelompokkan berdasarkan" data-testid="group-by" className={field} value={groupBy} onChange={(e) => onGroupBy(e.target.value as GroupBy)}>
              {GROUPS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}
        {view === 'board' && scopes.length > 1 && (
          <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
            Kolom
            <select aria-label="Cakupan board" data-testid="board-scope" className={field} value={scopeValue} onChange={(e) => onScope(e.target.value)}>
              {scopes.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <span className="ml-auto flex items-center gap-2">
          <span className="text-[11px] text-on-surface-variant" data-testid="count" aria-live="polite">
            {shown === total ? `${total} task` : `${shown} dari ${total} task`}
          </span>
          <button type="button" className={btn} data-testid="csv-btn" onClick={onCsv}>
            Ekspor CSV
          </button>
          <button type="button" className="rounded-lg border border-accent/60 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent" data-testid="new-task" onClick={onNew}>
            + Task
          </button>
        </span>
      </div>
      {periodOpen && (
        <PeriodPanel
          spec={query.period}
          kinds={query.periodKinds}
          today={today}
          startDay={periodStartDay}
          onClose={() => setPeriodOpen(false)}
          onApply={(period, periodKinds) => {
            set({ period, periodKinds });
            setPeriodOpen(false);
          }}
        />
      )}
      {open && (
        <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-outline-variant bg-surface-lowest p-2" data-testid="filter-panel">
          <Chips<Category> label="Kategori" values={[...CATEGORIES]} selected={query.categories} render={(c) => CATEGORY_LABEL[c]} onToggle={(c) => set({ categories: toggle(query.categories, c) })} />
          <Chips<string> label="Status" values={statuses.map((x) => x.id)} selected={query.statusIds} render={(id) => statuses.find((x) => x.id === id)?.name ?? id} onToggle={(id) => set({ statusIds: toggle(query.statusIds, id) })} />
          <Chips<Priority> label="Prioritas" values={[...PRIORITIES].reverse()} selected={query.priorities} render={(p) => PRIORITY_LABEL[p]} onToggle={(p) => set({ priorities: toggle(query.priorities, p) })} />
          <Chips<string> label="Assignee" values={assignees} selected={query.assignees} render={(a) => a} onToggle={(a) => set({ assignees: toggle(query.assignees, a) })} />
          <Chips<string> label="Label" values={labels} selected={query.labels} render={(l) => l} onToggle={(l) => set({ labels: toggle(query.labels, l) })} />
          <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
            Sumber
            <select aria-label="Sumber" className={field} value={query.source} onChange={(e) => set({ source: e.target.value as TaskQuery['source'] })}>
              <option value="all">Semua</option>
              <option value="local">Lokal</option>
              <option value="jira">Jira</option>
            </select>
          </label>
          <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
            Jatuh tempo
            <select aria-label="Jatuh tempo" data-testid="due-filter" className={field} value={query.due} onChange={(e) => set({ due: e.target.value as DueFilter })}>
              {DUES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1 text-[11px] text-on-surface-variant">
            Arsip
            <select aria-label="Arsip" className={field} value={query.archived} onChange={(e) => set({ archived: e.target.value as TaskQuery['archived'] })}>
              <option value="hide">Sembunyikan</option>
              <option value="show">Tampilkan</option>
              <option value="only">Hanya arsip</option>
            </select>
          </label>
          <button type="button" className={btn} data-testid="filter-reset" onClick={() => onQuery({ ...emptyQuery(), sort: query.sort, place: query.place })}>
            Reset filter
          </button>
        </div>
      )}
    </div>
  );
}
