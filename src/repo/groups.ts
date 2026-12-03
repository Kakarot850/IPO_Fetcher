import type { Db } from '../db';
import type { FilterMode } from '../domain/types';

type GroupDb = Pick<Db, 'group'>;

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

/** Returns the group, creating it with defaults if a command arrives before my_chat_member was seen. */
export async function getOrCreateGroup(db: GroupDb, chatId: bigint, title: string | null) {
  return db.group.upsert({ where: { chatId }, create: { chatId, title }, update: {} });
}

export async function updateGroupSettings(db: GroupDb, chatId: bigint, patch: GroupSettingsPatch) {
  return db.group.update({ where: { chatId }, data: patch });
}

export async function listActiveGroups(db: GroupDb) {
  return db.group.findMany({ where: { isActive: true }, orderBy: { createdAt: 'asc' } });
}

/** Group → supergroup upgrades change the chat id; carry settings over to the new id. */
export async function migrateGroup(db: GroupDb, oldChatId: bigint, newChatId: bigint): Promise<void> {
  const old = await db.group.findUnique({ where: { chatId: oldChatId } });
  if (!old) return;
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
    update: { isActive: true },
  });
  await deactivateGroup(db, oldChatId);
}
