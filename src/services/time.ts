/**
 * IST (Asia/Kolkata) helpers. IST is a fixed UTC+05:30 offset with no DST,
 * so plain offset arithmetic is exact. All Dates are real UTC instants.
 */
export const IST_OFFSET_MS = 330 * 60 * 1000;
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Default IST cut-off times used by the domain. */
export const IST_OPEN_TIME = { hour: 10, minute: 0 };
export const IST_CLOSE_TIME = { hour: 17, minute: 0 }; // UPI mandate cut-off
export const IST_LISTING_TIME = { hour: 10, minute: 0 };
export const IST_ALLOTMENT_TIME = { hour: 18, minute: 0 };

export interface IstParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
}

export function toIstParts(date: Date): IstParts {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/** Builds the UTC instant for a wall-clock time in IST. */
export function fromIst(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  return new Date(Date.UTC(year, month - 1, day, hour, minute) - IST_OFFSET_MS);
}

/** IST calendar day as `YYYY-MM-DD`. */
export function istDateKey(date: Date): string {
  const p = toIstParts(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Minutes elapsed since IST midnight (0-1439). */
export function istMinutesOfDay(date: Date): number {
  const p = toIstParts(date);
  return p.hour * 60 + p.minute;
}

/** UTC instant of 00:00 IST on the IST day containing `date`. */
export function istStartOfDay(date: Date): Date {
  const p = toIstParts(date);
  return fromIst(p.year, p.month, p.day);
}

/** Same IST calendar day as `date`, at the given IST wall-clock time. */
export function atIstTime(date: Date, hour: number, minute = 0): Date {
  const p = toIstParts(date);
  return fromIst(p.year, p.month, p.day, hour, minute);
}

export function sameIstDay(a: Date, b: Date): boolean {
  return istDateKey(a) === istDateKey(b);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** e.g. `Wed, 3 Dec` */
export function formatIstDate(date: Date): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return `${WEEKDAYS[shifted.getUTCDay()]}, ${shifted.getUTCDate()} ${MONTHS[shifted.getUTCMonth()]}`;
}

/** e.g. `5:00 PM` */
export function formatIstTime(date: Date): string {
  const p = toIstParts(date);
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return `${h12}:${pad2(p.minute)} ${p.hour < 12 ? 'AM' : 'PM'}`;
}

export function monthIndexFromName(name: string): number | null {
  const idx = MONTHS.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase());
  return idx === -1 ? null : idx + 1;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}
