import { istDateKey, istMinutesOfDay } from './time';

/**
 * IST time windows. A tick anywhere inside a window may send that window's alert; the
 * (chat, ipo, type, date_bucket) unique key guarantees it is sent at most once.
 * Windows are wide enough to absorb cron drift (Vercel Hobby crons can fire up to ~59 min late)
 * and a missed 15-minute external tick or two.
 */
export interface TimeWindow<S extends string = string> {
  slot: S;
  /** Suffix used in the date bucket, e.g. 2026-12-03@0930 */
  id: string;
  startMin: number; // inclusive, minutes after IST midnight
  endMin: number; // exclusive
}

const hm = (h: number, m = 0) => h * 60 + m;

export const DIGEST_WINDOWS: TimeWindow<'MORNING' | 'EVENING'>[] = [
  { slot: 'MORNING', id: '0930', startMin: hm(9, 30), endMin: hm(11, 30) },
  { slot: 'EVENING', id: '1830', startMin: hm(18, 30), endMin: hm(20, 30) },
];

/** Closing-day pings; the afternoon window ends at the 17:00 cut-off. */
export const URGENCY_WINDOWS: TimeWindow<'MORNING' | 'AFTERNOON'>[] = [
  { slot: 'MORNING', id: '1000', startMin: hm(10), endMin: hm(12) },
  { slot: 'AFTERNOON', id: '1500', startMin: hm(15), endMin: hm(17) },
];

/** Listing-day results are posted from 10:05 IST (after the 10:00 listing) until end of day. */
export const LISTING_START_MIN = hm(10, 5);

/** Event alerts (new IPO, IPO open, allotment) are held back outside these hours. */
export const ACTIVE_HOURS = { startMin: hm(8), endMin: hm(21, 30) };

export function activeWindow<S extends string>(windows: TimeWindow<S>[], now: Date): TimeWindow<S> | null {
  const m = istMinutesOfDay(now);
  return windows.find((w) => m >= w.startMin && m < w.endMin) ?? null;
}

export function withinActiveHours(now: Date): boolean {
  const m = istMinutesOfDay(now);
  return m >= ACTIVE_HOURS.startMin && m < ACTIVE_HOURS.endMin;
}

export function windowBucket(window: TimeWindow, now: Date): string {
  return `${istDateKey(now)}@${window.id}`;
}
