import type { Db } from '../db';
import type { FilterMode } from '../domain/types';
import { isUniqueViolation } from './errors';

type GroupDb = Pick<Db, 'group'>;
type GroupMigrateDb = GroupDb & Partial<Pick<Db, 'alertLog'>>;

export interface GroupSettingsPatch {
  minGainPct?: number;
  filterMode?: FilterMode;
  dailyDigestEnabled?: boolean;
  autoPinActive?: boolean;
  lastPinnedMessageId?: number | null;
  title?: string | null;
}

/** Registers (or re-activates) a group. Existing settings are preserved on re-add. */
export async function registerGroup(db: GroupDb, chatId: bigint, title: string | null) {
  return db.group.upsert({
    where: { chatId },
    create: { chatId, title, isActive: true },
    update: { title, isActive: true },
  });
}

export async function deactivateGroup(db: GroupDb, chatId: bigint): Promise<void> {
  await db.group.updateMany({ where: { chatId }, data: { isActive: false } });
}

export async function getGroup(db: GroupDb, chatId: bigint) {
  return db.group.findUnique({ where: { chatId } });
}

/** Returns the group, creating it with defaults or re-activating it if a command arrives. */
export async function getOrCreateGroup(db: GroupDb, chatId: bigint, title: string | null) {
  return db.group.upsert({
    where: { chatId },
    create: { chatId, title, isActive: true },
    update: { isActive: true, ...(title ? { title } : {}) },
  });
}

export async function updateGroupSettings(db: GroupDb, chatId: bigint, patch: GroupSettingsPatch) {
  return db.group.update({ where: { chatId }, data: patch });
}

export async function listActiveGroups(db: GroupDb) {
  return db.group.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
}

/**
 * Group → supergroup upgrades change the chat id; carry settings (and alert logs when available)
 * over to the new id. Uses `update` as well because Telegram often sends `my_chat_member` for the
 * new supergroup id before `migrate_to_chat_id` on the old group id.
 */
export async function migrateGroup(db: GroupMigrateDb, oldChatId: bigint, newChatId: bigint): Promise<void> {
  const old = await db.group.findUnique({ where: { chatId: oldChatId } });
  if (!old) return;
  const settings = {
    title: old.title ?? undefined,
    minGainPct: old.minGainPct,
    filterMode: old.filterMode,
    dailyDigestEnabled: old.dailyDigestEnabled,
    autoPinActive: old.autoPinActive,
    isActive: true,
  };
  await db.group.upsert({
    where: { chatId: newChatId },
    create: {
      chatId: newChatId,
      title: old.title,
      minGainPct: old.minGainPct,
      filterMode: old.filterMode,
      dailyDigestEnabled: old.dailyDigestEnabled,
      autoPinActive: old.autoPinActive,
      isActive: true,
      createdAt: old.createdAt,
    },
    update: settings,
  });

  if (db.alertLog) {
    const oldAlerts = await db.alertLog.findMany({ where: { chatId: oldChatId } });
    for (const alert of oldAlerts) {
      try {
        await db.alertLog.create({
          data: {
            chatId: newChatId,
            ipoId: alert.ipoId,
            alertType: alert.alertType,
            dateBucket: alert.dateBucket,
            messageId: alert.messageId,
          },
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
  }

  await deactivateGroup(db, oldChatId);
}
