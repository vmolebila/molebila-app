import { describe, expect, it } from 'vitest';
import { addMonths, monthGrid, monthLabel, weekdayLabels } from '../shared/taskCalendar.js';

describe('calendar helpers', () => {
  it('builds 42 consecutive days covering the month, Monday start', () => {
    const g = monthGrid(2025, 4, 1); // May 2025 starts on Thursday
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2025-04-28');
    expect(g[3]).toBe('2025-05-01');
    expect(g.includes('2025-05-31')).toBe(true);
    for (let i = 1; i < g.length; i++) expect(new Date(g[i]).getTime() - new Date(g[i - 1]).getTime()).toBe(86_400_000);
  });
  it('Sunday start and a month that begins on the first column', () => {
    expect(monthGrid(2025, 4, 0)[0]).toBe('2025-04-27');
    expect(monthGrid(2025, 8, 1)[0]).toBe('2025-09-01'); // Sep 2025 starts on Monday
    expect(monthGrid(2024, 1, 1).includes('2024-02-29')).toBe(true); // leap day
  });
  it('moves across years and labels in Indonesian', () => {
    expect(addMonths(2025, 11, 1)).toEqual({ year: 2026, month: 0 });
    expect(addMonths(2025, 0, -1)).toEqual({ year: 2024, month: 11 });
    expect(monthLabel(2025, 7)).toBe('Agustus 2025');
    expect(weekdayLabels(1)[0]).toBe('Sen');
    expect(weekdayLabels(0)[0]).toBe('Min');
  });
});
