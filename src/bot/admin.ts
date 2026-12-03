import type { Api, Context } from 'grammy';

/** Telegram's "GroupAnonymousBot", the sender of messages from anonymous admins. */
const ANONYMOUS_ADMIN_BOT_ID = 1087968824;

export function isGroupChat(type: string | undefined): boolean {
  return type === 'group' || type === 'supergroup';
}

export async function isChatAdmin(api: Pick<Api, 'getChatMember'>, chatId: number, userId: number): Promise<boolean> {
  try {
    const member = await api.getChatMember(chatId, userId);
    return member.status === 'creator' || member.status === 'administrator';
  } catch {
    return false;
  }
}

/**
 * True when the sender may change group settings: a creator/administrator,
 * or an anonymous admin posting as the group itself.
 */
export async function senderIsAdmin(ctx: Context): Promise<boolean> {
  const chat = ctx.chat;
  if (!chat) return false;
  if (chat.type === 'private') return true;
  if (ctx.message?.sender_chat?.id === chat.id) return true;
  const userId = ctx.from?.id;
  if (!userId || userId === ANONYMOUS_ADMIN_BOT_ID) return ctx.message?.sender_chat?.id === chat.id;
  return isChatAdmin(ctx.api, chat.id, userId);
}

export const NOT_ADMIN_WARNING = '⛔ Only group admins can change bot settings.';
