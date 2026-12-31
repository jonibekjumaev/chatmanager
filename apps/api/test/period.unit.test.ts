import { describe, expect, it } from 'vitest';
import { parseWorkingHours, periodFor, startOfTashkentDay } from '../src/analytics/period';

describe('Tashkent periods', () => {
  it('starts the day at 00:00 UTC+5 (19:00 UTC the day before)', () => {
    expect(startOfTashkentDay(new Date('2026-03-10T10:00:00Z')).toISOString()).toBe('2026-03-09T19:00:00.000Z');
    // 20:00 UTC is already the next day in Tashkent
    expect(startOfTashkentDay(new Date('2026-03-10T20:00:00Z')).toISOString()).toBe('2026-03-10T19:00:00.000Z');
  });

  it('7 days = today and the six before; previous is the 7 days before that', () => {
    const p = periodFor(7, new Date('2026-03-10T10:00:00Z'));
    expect(p.since.toISOString()).toBe('2026-03-03T19:00:00.000Z');
    expect(p.previous.toISOString()).toBe('2026-02-24T19:00:00.000Z');
    expect(periodFor(1, new Date('2026-03-10T10:00:00Z')).since.toISOString()).toBe('2026-03-09T19:00:00.000Z');
  });

  it('reads clear working-hour ranges and nothing else', () => {
    expect(parseWorkingHours('9-18')).toEqual({ start: 9, end: 18 });
    expect(parseWorkingHours('Dushanba-Shanba 09:00 – 18:00')).toEqual({ start: 9, end: 18 });
    expect(parseWorkingHours('9.00-18.30')).toEqual({ start: 9, end: 19 });
    expect(parseWorkingHours('har kuni')).toBeNull();
    expect(parseWorkingHours('9-9')).toBeNull();
    expect(parseWorkingHours('9-31')).toBeNull();
    expect(parseWorkingHours(null)).toBeNull();
  });
});
