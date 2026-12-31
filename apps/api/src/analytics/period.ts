/** Uzbekistan has one time zone and no daylight saving: UTC+5. All shops are there. */
export const TASHKENT_OFFSET_H = 5;
const H = 3600_000;
const DAY = 24 * H;

/** The start of the Tashkent calendar day that contains `now`, as a real instant. */
export function startOfTashkentDay(now = new Date()): Date {
  const local = now.getTime() + TASHKENT_OFFSET_H * H;
  return new Date(Math.floor(local / DAY) * DAY - TASHKENT_OFFSET_H * H);
}

/**
 * "Today" = since midnight; "7 days" = today and the 6 days before. `previous` is the period of the
 * same length right before it (for "+12% compared to before").
 */
export function periodFor(days: number, now = new Date()) {
  const since = new Date(startOfTashkentDay(now).getTime() - (days - 1) * DAY);
  const previous = new Date(since.getTime() - days * DAY);
  return { days, since, previous };
}

/**
 * Reads "9-18", "9:00-18:00", "09.00 – 18.30" and similar into whole hours [start, end).
 * Returns null for anything else: the owner writes this as free text, so we only trust a clear range.
 */
export function parseWorkingHours(text: unknown): { start: number; end: number } | null {
  if (typeof text !== 'string') return null;
  const m = text.match(/(\d{1,2})(?:[:.]\d{2})?\s*[-–—]\s*(\d{1,2})(?:[:.](\d{2}))?/);
  if (!m) return null;
  const start = Number(m[1]);
  let end = Number(m[2]);
  if (m[3] && Number(m[3]) > 0) end += 1; // 18:30 closes inside the 18th hour
  if (start > 23 || end > 24 || start === end) return null;
  return { start, end };
}
