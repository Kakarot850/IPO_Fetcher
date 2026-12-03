import { DAY_MS, HOUR_MS, MINUTE_MS } from './time';

/** Countdowns at or below this remaining time render with the 🚨 urgency marker. */
export const URGENT_THRESHOLD_MS = 6 * HOUR_MS;

/**
 * Formats the remaining time as `Xd Xh Xm`, dropping leading zero units.
 * Rounds partial minutes up so "0m" is never shown while the window is still open.
 */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / MINUTE_MS));
  const days = Math.floor(totalMinutes / (DAY_MS / MINUTE_MS));
  const hours = Math.floor((totalMinutes % (DAY_MS / MINUTE_MS)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/**
 * Live closing countdown, computed on every render from `closeAt - now`.
 * Returns e.g. `⏳ Closes in: 1d 6h 25m`, `🚨 Closes in: 2h 15m`, or `🔒 Closed`.
 */
export function formatCloseCountdown(closeAt: Date | null | undefined, now: Date): string {
  if (!closeAt) return '⏳ Close date: TBA';
  const remaining = closeAt.getTime() - now.getTime();
  if (remaining <= 0) return '🔒 Closed';
  const icon = remaining <= URGENT_THRESHOLD_MS ? '🚨' : '⏳';
  return `${icon} Closes in: ${formatDuration(remaining)}`;
}

/** `🗓 Opens in: 2d 3h 0m` for upcoming issues. */
export function formatOpenCountdown(openAt: Date | null | undefined, now: Date): string {
  if (!openAt) return '🗓 Open date: TBA';
  const remaining = openAt.getTime() - now.getTime();
  if (remaining <= 0) return '🟢 Open now';
  return `🗓 Opens in: ${formatDuration(remaining)}`;
}
