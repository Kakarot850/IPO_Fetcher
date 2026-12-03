import type { Db } from '../db';
import { isNotFound, isUniqueViolation } from './errors';

export type AlertType =
  | 'NEW_IPO'
  | 'IPO_OPEN'
  | 'DIGEST'
  | 'CLOSING_URGENCY'
  | 'ALLOTMENT'
  | 'LISTING';

export interface AlertKey {
  chatId: bigint;
  ipoId: string;
  alertType: AlertType;
  dateBucket: string;
}

/** Synthetic ipo_id used for multi-IPO messages such as the daily digest. */
export const DIGEST_IPO_ID = '__digest__';
/** Bucket for alerts that must fire at most once per (chat, IPO, type) ever. */
export const ONCE_BUCKET = 'once';

type AlertDb = Pick<Db, 'alertLog'>;

/**
 * Atomically claims an alert slot. Returns true if this caller owns the send;
 * false if another (overlapping or retried) tick already claimed it.
 * The unique index on (chat_id, ipo_id, alert_type, date_bucket) is the source of truth.
 */
export async function claimAlert(db: AlertDb, key: AlertKey): Promise<boolean> {
  try {
    await db.alertLog.create({ data: { ...key } });
    return true;
  } catch (err) {
    if (isUniqueViolation(err)) return false;
    throw err;
  }
}

/** Releases a claim after a send failed transiently, so a later tick can retry it. */
export async function releaseAlert(db: AlertDb, key: AlertKey): Promise<void> {
  try {
    await db.alertLog.delete({ where: { chatId_ipoId_alertType_dateBucket: key } });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

export async function recordAlertMessageId(db: AlertDb, key: AlertKey, messageId: number): Promise<void> {
  await db.alertLog.update({ where: { chatId_ipoId_alertType_dateBucket: key }, data: { messageId } });
}

export async function hasAlert(db: AlertDb, key: AlertKey): Promise<boolean> {
  const row = await db.alertLog.findUnique({ where: { chatId_ipoId_alertType_dateBucket: key } });
  return row !== null;
}

/** Loads every existing claim for the given types so the planner can skip them without N queries. */
export async function loadAlertKeys(db: AlertDb, alertTypes: AlertType[], dateBuckets: string[]): Promise<Set<string>> {
  const rows = await db.alertLog.findMany({
    where: { alertType: { in: alertTypes }, dateBucket: { in: dateBuckets } },
    select: { chatId: true, ipoId: true, alertType: true, dateBucket: true },
  });
  return new Set(rows.map((r) => alertKeyString({ ...r, alertType: r.alertType as AlertType })));
}

export function alertKeyString(key: AlertKey): string {
  return `${key.chatId}|${key.ipoId}|${key.alertType}|${key.dateBucket}`;
}
