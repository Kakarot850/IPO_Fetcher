import type { Db } from '../db';
import { HOUR_MS } from '../services/time';
import { isUniqueViolation } from './errors';

type ReminderDb = Pick<Db, 'dmReminder'>;

export const REMINDER_LEAD_MS = 3 * HOUR_MS;

export type ReminderResult = 'created' | 'exists' | 'too_late';

/** Registers a DM reminder 3h before close. Idempotent per (user, IPO). */
export async function createReminder(
  db: ReminderDb,
  userId: bigint,
  ipoId: string,
  closeDate: Date,
  now: Date,
): Promise<ReminderResult> {
  if (closeDate.getTime() <= now.getTime()) return 'too_late';
  // If we're already inside the 3h window, remind on the next tick.
  const remindAt = new Date(Math.max(closeDate.getTime() - REMINDER_LEAD_MS, now.getTime()));
  try {
    await db.dmReminder.create({ data: { userId, ipoId, remindAt } });
    return 'created';
  } catch (err) {
    if (isUniqueViolation(err)) return 'exists';
    throw err;
  }
}

export async function findDueReminders(db: ReminderDb, now: Date, limit = 200) {
  return db.dmReminder.findMany({
    where: { sentAt: null, remindAt: { lte: now } },
    orderBy: { remindAt: 'asc' },
    take: limit,
  });
}

/** Atomic claim: only one concurrent tick flips sent_at from NULL. */
export async function claimReminder(db: ReminderDb, id: number, now: Date): Promise<boolean> {
  const res = await db.dmReminder.updateMany({ where: { id, sentAt: null }, data: { sentAt: now } });
  return res.count === 1;
}

export async function releaseReminder(db: ReminderDb, id: number): Promise<void> {
  await db.dmReminder.updateMany({ where: { id }, data: { sentAt: null } });
}
