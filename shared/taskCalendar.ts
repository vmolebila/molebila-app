/** Month grid helpers for the calendar view. Plain date strings, UTC arithmetic: no time zone drift. */

const p2 = (n: number) => String(n).padStart(2, '0');
export const ymd = (d: Date) => `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;

/** Six weeks of dates (42 cells) that cover `month` (0-11), starting on Monday (1) or Sunday (0). */
export function monthGrid(year: number, month: number, weekStart: 0 | 1): string[] {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (first.getUTCDay() - weekStart + 7) % 7;
  const start = Date.UTC(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, i) => ymd(new Date(start + i * 86_400_000)));
}

/** Moves a `{year, month}` by `delta` months. */
export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() };
}

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
export const monthLabel = (year: number, month: number) => `${MONTHS[month]} ${year}`;

export const weekdayLabels = (weekStart: 0 | 1): string[] => {
  const all = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  return Array.from({ length: 7 }, (_, i) => all[(i + weekStart) % 7]);
};
