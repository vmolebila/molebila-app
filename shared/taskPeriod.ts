/**
 * Date ranges for filters and reports. Plain `YYYY-MM-DD` strings in the user's own calendar, UTC arithmetic only,
 * so a period never shifts with the time zone or a daylight saving change.
 */
import { addDays, isDateString } from './task.js';

export interface DateRange {
  /** First day, inclusive. */
  from: string;
  /** Last day, inclusive. */
  to: string;
}

/**
 * What the user picked. Relative choices (`cycle`, `month`, `recent`) are resolved again every time against today's date,
 * so "Periode ini" stays correct tomorrow without being saved as fixed dates.
 */
export type PeriodSpec =
  | { mode: 'day'; date: string }
  | { mode: 'range'; from: string; to: string }
  /** The cycle that starts on the configured day of the month. `offset` 0 = current, -1 = previous, 1 = next. */
  | { mode: 'cycle'; offset: number }
  /** A calendar month. */
  | { mode: 'month'; offset: number }
  /** The last `days` days including today (1 = today). */
  | { mode: 'recent'; days: number };

export const MIN_START_DAY = 1;
/** Days above 28 do not exist in every month, so a cycle cannot start there. */
export const MAX_START_DAY = 28;
export const MAX_RANGE_DAYS = 366;

const p2 = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m0: number, d: number) => {
  const dt = new Date(Date.UTC(y, m0, d));
  return `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`;
};
const parts = (date: string) => ({ y: Number(date.slice(0, 4)), m0: Number(date.slice(5, 7)) - 1, d: Number(date.slice(8, 10)) });

export const clampStartDay = (n: unknown): number => {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.trunc(n) : 1;
  return Math.min(MAX_START_DAY, Math.max(MIN_START_DAY, v));
};

/**
 * The cycle that starts on `startDay` and ends the day before `startDay` of the next month.
 * Example, start day 14 and today 2026-10-20: 2026-10-14 to 2026-11-13. On 2026-10-05: 2026-09-14 to 2026-10-13.
 * Start day 1 gives the calendar month.
 */
export function cycleRange(today: string, startDay: number, offset = 0): DateRange {
  const sd = clampStartDay(startDay);
  const { y, m0, d } = parts(today);
  const startMonth = (d >= sd ? m0 : m0 - 1) + offset;
  return { from: ymd(y, startMonth, sd), to: addDays(ymd(y, startMonth + 1, sd), -1) };
}

/** A calendar month, `offset` months away from today's month. */
export function monthRange(today: string, offset = 0): DateRange {
  const { y, m0 } = parts(today);
  return { from: ymd(y, m0 + offset, 1), to: addDays(ymd(y, m0 + offset + 1, 1), -1) };
}

export function resolvePeriod(spec: PeriodSpec, today: string, startDay: number): DateRange {
  switch (spec.mode) {
    case 'day':
      return { from: spec.date, to: spec.date };
    case 'range':
      return { from: spec.from, to: spec.to };
    case 'cycle':
      return cycleRange(today, startDay, spec.offset);
    case 'month':
      return monthRange(today, spec.offset);
    case 'recent':
      return { from: addDays(today, -(Math.max(1, spec.days) - 1)), to: today };
  }
}

/** `null` when the range is usable, otherwise the reason (in Indonesian, for the form). */
export function rangeError(r: DateRange, maxDays = MAX_RANGE_DAYS): string | null {
  if (!isDateString(r.from) || !isDateString(r.to)) return 'Isi tanggal awal dan akhir.';
  if (r.from > r.to) return 'Tanggal awal tidak boleh setelah tanggal akhir.';
  const days = Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;
  if (days > maxDays) return `Periode terlalu panjang (maksimal ${maxDays} hari).`;
  return null;
}

export const inRange = (date: string, r: DateRange): boolean => date >= r.from && date <= r.to;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
export const dateLabel = (date: string): string => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
/** `16 Okt`, for tight places. */
export const shortDateLabel = (date: string): string => `${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
export const rangeLabel = (r: DateRange): string => (r.from === r.to ? dateLabel(r.from) : `${dateLabel(r.from)} – ${dateLabel(r.to)}`);

/** Label for what the user picked, for the filter chip. */
export function specLabel(spec: PeriodSpec, today: string, startDay: number): string {
  const range = rangeLabel(resolvePeriod(spec, today, startDay));
  switch (spec.mode) {
    case 'cycle':
      return `${spec.offset === 0 ? 'Periode ini' : spec.offset < 0 ? 'Periode lalu' : 'Periode depan'}: ${range}`;
    case 'month':
      return `${spec.offset === 0 ? 'Bulan ini' : spec.offset < 0 ? 'Bulan lalu' : 'Bulan depan'}: ${range}`;
    case 'recent':
      return spec.days === 1 ? `Hari ini: ${range}` : `${spec.days} hari terakhir: ${range}`;
    default:
      return range;
  }
}

/** Reads a spec from untrusted storage (localStorage). Anything unexpected gives `null`. */
export function parsePeriodSpec(raw: unknown): PeriodSpec | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const int = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
  switch (r.mode) {
    case 'day':
      return isDateString(r.date) ? { mode: 'day', date: r.date } : null;
    case 'range':
      return isDateString(r.from) && isDateString(r.to) ? { mode: 'range', from: r.from, to: r.to } : null;
    case 'cycle':
    case 'month': {
      const o = int(r.offset, -24, 24);
      return o === null ? null : { mode: r.mode, offset: o };
    }
    case 'recent': {
      const d = int(r.days, 1, MAX_RANGE_DAYS);
      return d === null ? null : { mode: 'recent', days: d };
    }
    default:
      return null;
  }
}
