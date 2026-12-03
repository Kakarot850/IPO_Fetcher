import type { Bot } from 'grammy';

export interface ApiCall {
  method: string;
  payload: Record<string, any>;
}

export interface FakeTelegramOptions {
  /** user ids that are group admins */
  admins?: number[];
  /** user/chat ids that answer 403 (never started the bot / kicked) */
  forbidden?: number[];
  /** chat ids that answer 429 once with retry_after */
  rateLimitedOnce?: number[];
  botCanPin?: boolean;
}

export const BOT_INFO = {
  id: 4242,
  is_bot: true as const,
  first_name: 'IPO Tracker',
  username: 'ipo_test_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  supports_guest_queries: false,
  needs_inline_query_location: false,
  can_connect_to_business: false,
  has_main_web_app: false,
};

/** Intercepts every Bot API call made through `api` and answers with canned results. */
export function installFakeTelegram(api: Bot['api'], opts: FakeTelegramOptions = {}) {
  const calls: ApiCall[] = [];
  const limited = new Set(opts.rateLimitedOnce ?? []);
  let messageId = 100;
  api.config.use(async (_prev, method, payload: any) => {
    calls.push({ method, payload });
    const chatId = payload?.chat_id ?? payload?.user_id;
    if ((opts.forbidden ?? []).includes(Number(payload?.chat_id))) {
      return { ok: false, error_code: 403, description: 'Forbidden: bot was kicked from the group chat' } as any;
    }
    if (limited.has(Number(chatId)) && method === 'sendMessage') {
      limited.delete(Number(chatId));
      return { ok: false, error_code: 429, description: 'Too Many Requests: retry after 1', parameters: { retry_after: 1 } } as any;
    }
    switch (method) {
      case 'getChatMember': {
        if (payload.user_id === BOT_INFO.id) {
          return {
            ok: true,
            result: opts.botCanPin
              ? { status: 'administrator', can_pin_messages: true, user: { id: BOT_INFO.id } }
              : { status: 'member', user: { id: BOT_INFO.id } },
          } as any;
        }
        const isAdmin = (opts.admins ?? []).includes(payload.user_id);
        return { ok: true, result: { status: isAdmin ? 'administrator' : 'member', user: { id: payload.user_id } } } as any;
      }
      case 'sendMessage':
        return {
          ok: true,
          result: { message_id: ++messageId, date: 0, chat: { id: payload.chat_id, type: 'supergroup' }, text: payload.text },
        } as any;
      default:
        return { ok: true, result: true } as any;
    }
  });
  return {
    calls,
    sent: () => calls.filter((c) => c.method === 'sendMessage'),
    last: (method: string) => [...calls].reverse().find((c) => c.method === method),
  };
}

let updateId = 1;
const user = (id: number) => ({ id, is_bot: false, first_name: `U${id}` });
const groupChat = (id: number) => ({ id, type: 'supergroup' as const, title: 'IPO Traders' });
const privateChat = (id: number) => ({ id, type: 'private' as const, first_name: `U${id}` });

export function commandUpdate(text: string, opts: { chatId?: number; userId?: number; private?: boolean } = {}) {
  const userId = opts.userId ?? 7;
  const chat = opts.private ? privateChat(userId) : groupChat(opts.chatId ?? -1001);
  const command = text.split(' ')[0]!;
  return {
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: 0,
      chat,
      from: user(userId),
      text,
      entities: [{ type: 'bot_command' as const, offset: 0, length: command.length }],
    },
  };
}

export function callbackUpdate(data: string, opts: { chatId?: number; userId?: number } = {}) {
  return {
    update_id: updateId++,
    callback_query: {
      id: `cq${updateId}`,
      from: user(opts.userId ?? 7),
      chat_instance: 'ci',
      data,
      message: { message_id: 55, date: 0, chat: groupChat(opts.chatId ?? -1001), text: 'old' },
    },
  };
}

export function myChatMemberUpdate(oldStatus: string, newStatus: string, chatId = -1001) {
  const member = (status: string) => ({ status, user: { id: BOT_INFO.id, is_bot: true, first_name: 'IPO Tracker' } });
  return {
    update_id: updateId++,
    my_chat_member: {
      chat: groupChat(chatId),
      from: user(7),
      date: 0,
      old_chat_member: member(oldStatus),
      new_chat_member: member(newStatus),
    },
  };
}
