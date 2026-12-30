import { useMemo, useState } from 'react';
import { ACTIVITY_KINDS, ACTIVITY_LABEL, DEFAULT_ACTIVITY_KINDS, type ActivityKind } from '../../../shared/taskActivityDates';
import { rangeError, rangeLabel, resolvePeriod, type PeriodSpec } from '../../../shared/taskPeriod';
import { btn, btnPrimary, field } from './ui';

const PRESETS: { label: string; spec: PeriodSpec }[] = [
  { label: 'Hari ini', spec: { mode: 'recent', days: 1 } },
  { label: '7 hari terakhir', spec: { mode: 'recent', days: 7 } },
  { label: '30 hari terakhir', spec: { mode: 'recent', days: 30 } },
  { label: 'Periode ini', spec: { mode: 'cycle', offset: 0 } },
  { label: 'Periode lalu', spec: { mode: 'cycle', offset: -1 } },
  { label: 'Periode depan', spec: { mode: 'cycle', offset: 1 } },
  { label: 'Bulan ini', spec: { mode: 'month', offset: 0 } },
  { label: 'Bulan lalu', spec: { mode: 'month', offset: -1 } },
];

const same = (a: PeriodSpec, b: PeriodSpec) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Pick a date, a range or a period, then press "Terapkan". Nothing is filtered until then (the choice is a draft).
 * Relative choices (like "Periode ini") are saved as such, so they follow the date.
 */
export default function PeriodPanel({
  spec,
  kinds,
  today,
  startDay,
  onApply,
  onClose,
}: {
  spec: PeriodSpec | null;
  kinds: ActivityKind[];
  today: string;
  startDay: number;
  onApply: (spec: PeriodSpec | null, kinds: ActivityKind[]) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<PeriodSpec>(spec ?? { mode: 'cycle', offset: 0 });
  const [draftKinds, setDraftKinds] = useState<ActivityKind[]>(kinds);
  const range = useMemo(() => resolvePeriod(draft, today, startDay), [draft, today, startDay]);
  const error = rangeError(range);
  const noKinds = draftKinds.length === 0;

  const day = draft.mode === 'day' ? draft.date : '';
  const from = draft.mode === 'range' ? draft.from : '';
  const to = draft.mode === 'range' ? draft.to : '';
  const toggleKind = (k: ActivityKind) => setDraftKinds((l) => (l.includes(k) ? l.filter((x) => x !== k) : [...l, k]));

  return (
    <div className="mt-2 rounded-lg border border-outline-variant bg-surface-lowest p-3" data-testid="period-panel" role="group" aria-label="Filter tanggal dan periode">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pilihan cepat">
        {PRESETS.map((p) => {
          const on = same(draft, p.spec);
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={on}
              onClick={() => setDraft(p.spec)}
              className={`rounded-full border px-2.5 py-1 text-[11px] transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${on ? 'border-accent/60 bg-accent/15 text-accent' : 'border-outline-variant text-on-surface-variant hover:text-on-surface'}`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-end gap-4">
        <div>
          <label htmlFor="pf-day" className="mb-1 block text-[11px] uppercase tracking-widest text-on-surface-variant">
            Satu tanggal
          </label>
          <input id="pf-day" data-testid="period-day" type="date" className={field} value={day} onChange={(e) => setDraft(e.target.value ? { mode: 'day', date: e.target.value } : { mode: 'cycle', offset: 0 })} />
        </div>
        <div className="flex items-end gap-2">
          <div>
            <label htmlFor="pf-from" className="mb-1 block text-[11px] uppercase tracking-widest text-on-surface-variant">
              Dari
            </label>
            <input id="pf-from" data-testid="period-from" type="date" className={field} value={from} onChange={(e) => setDraft({ mode: 'range', from: e.target.value, to: draft.mode === 'range' ? draft.to : e.target.value })} />
          </div>
          <div>
            <label htmlFor="pf-to" className="mb-1 block text-[11px] uppercase tracking-widest text-on-surface-variant">
              Sampai
            </label>
            <input id="pf-to" data-testid="period-to" type="date" className={field} value={to} onChange={(e) => setDraft({ mode: 'range', from: draft.mode === 'range' ? draft.from : e.target.value, to: e.target.value })} />
          </div>
        </div>
      </div>

      <p className="mt-2 text-xs text-on-surface" data-testid="period-range" aria-live="polite">
        Rentang: <strong>{rangeLabel(range)}</strong>
      </p>
      <p className="text-[11px] text-on-surface-variant">Periode dimulai tanggal {startDay} setiap bulan. Ubah di Pengaturan → Umum.</p>
      {error && (
        <p role="alert" data-testid="period-error" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}

      <fieldset className="mt-3">
        <legend className="mb-1 text-[11px] uppercase tracking-widest text-on-surface-variant">Aktivitas yang dihitung</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {ACTIVITY_KINDS.map((k) => (
            <label key={k} className="flex items-center gap-1.5 text-xs text-on-surface">
              <input type="checkbox" className="accent-cyan-400" data-testid={`kind-${k}`} checked={draftKinds.includes(k)} onChange={() => toggleKind(k)} />
              {ACTIVITY_LABEL[k]}
            </label>
          ))}
        </div>
        {noKinds && <p className="mt-1 text-xs text-warning">Pilih minimal satu jenis aktivitas.</p>}
      </fieldset>

      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={btnPrimary} data-testid="period-apply" disabled={Boolean(error) || noKinds} onClick={() => onApply(draft, draftKinds)}>
          Terapkan
        </button>
        <button type="button" className={btn} data-testid="period-clear" onClick={() => onApply(null, [...DEFAULT_ACTIVITY_KINDS])}>
          Hapus filter periode
        </button>
        <button type="button" className={btn} onClick={onClose}>
          Tutup
        </button>
      </div>
    </div>
  );
}
