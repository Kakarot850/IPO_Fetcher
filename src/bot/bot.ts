import { Bot, GrammyError, InlineKeyboard, type Context } from 'grammy';
import type { BotFullInfo } from 'grammy/types';
import { optionalEnv } from '../config';
import type { Db } from '../db';
import type { GroupSettings, IpoView } from '../domain/types';
import { getIpo, listByStatus, listRecentlyClosed } from '../repo/ipos';
import {
  deactivateGroup,
  getOrCreateGroup,
  migrateGroup,
  registerGroup,
  updateGroupSettings,
} from '../repo/groups';
import { createReminder, REMINDER_LEAD_MS } from '../repo/reminders';
import { formatCloseCountdown } from '../services/countdown';
import { escapeHtml } from '../services/html';
import {
  closedList,
  gmpLeaderboard,
  helpText,
  ipoCard,
  ipoDetails,
  openList,
  settingsText,
  upcomingList,
  welcomeCard,
  type CardEntry,
} from '../services/templates';
import { evaluateThreshold, parseGainCommand } from '../services/threshold';
import { formatIstDate, formatIstTime } from '../services/time';
import { NOT_ADMIN_WARNING, isChatAdmin, isGroupChat, senderIsAdmin } from './admin';
import {
  canRemind,
  deepLink,
  detailsKeyboard,
  gainModeToggleKeyboard,
  gainQuickKeyboard,
  ipoCardKeyboard,
  listKeyboard,
  settingsKeyboard,
  type Origin,
} from './keyboards';

export interface BotDeps {
  db: Db;
  now?: () => Date;
}

const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };

export function isForbidden(err: unknown): boolean {
  return err instanceof GrammyError && err.error_code === 403;
}

function isNotModified(err: unknown): boolean {
  return err instanceof GrammyError && /message is not modified/i.test(err.description);
}

type MemberLike = { status: string; is_member?: boolean };
function isPresent(m: MemberLike): boolean {
  return m.status === 'member' || m.status === 'administrator' || m.status === 'creator' || (m.status === 'restricted' && !!m.is_member);
}

export function createBot(token: string, deps: BotDeps, botInfo?: BotFullInfo): Bot {
  const bot = new Bot(token, botInfo ? { botInfo } : undefined);
  const db = deps.db;
  const now = deps.now ?? (() => new Date());

  // Normalize leading bot commands so mobile auto-capitalization (/Set 20, /SETGAIN 25) matches.
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    const ent = msg?.entities?.[0];
    if (msg?.text && ent?.type === 'bot_command' && ent.offset === 0) {
      const cmd = msg.text.slice(0, ent.length);
      const lower = cmd.toLowerCase();
      if (cmd !== lower) {
        msg.text = lower + msg.text.slice(ent.length);
      }
    }
    await next();
  });

  /** Bot username for deep links (getMe result, else BOT_USERNAME). */
  const username = (ctx: Context): string | null => ctx.me.username ?? optionalEnv('BOT_USERNAME') ?? null;

  const chatTitle = (ctx: Context) => (ctx.chat && 'title' in ctx.chat ? (ctx.chat.title ?? null) : null);

  async function settingsFor(ctx: Context): Promise<GroupSettings | null> {
    if (!ctx.chat || !isGroupChat(ctx.chat.type)) return null;
    return getOrCreateGroup(db, BigInt(ctx.chat.id), chatTitle(ctx));
  }

  function toEntries(ipos: IpoView[], settings: GroupSettings | null): { entries: CardEntry[]; hiddenCount: number } {
    if (!settings) {
      return { entries: ipos.map((ipo) => ({ ipo, highlight: false })), hiddenCount: 0 };
    }
    const entries: CardEntry[] = [];
    let hiddenCount = 0;
    for (const ipo of ipos) {
      const decision = evaluateThreshold(ipo, settings);
      if (!decision.include) {
        hiddenCount++;
        continue;
      }
      entries.push({ ipo, highlight: decision.highlight });
    }
    return { entries, hiddenCount };
  }

  async function safeEdit(ctx: Context, text: string, reply_markup?: InlineKeyboard) {
    try {
      await ctx.editMessageText(text, { ...HTML, reply_markup });
    } catch (err) {
      if (!isNotModified(err)) throw err;
    }
  }

  async function renderList(origin: Exclude<Origin, 'c'>, settings: GroupSettings | null) {
    const t = now();
    const ipos = await listByStatus(db, [origin === 'o' ? 'OPEN' : 'UPCOMING']);
    const { entries, hiddenCount } = toEntries(ipos, settings);
    const minGainPct = settings?.minGainPct ?? 0;
    const text =
      origin === 'o' ? openList(entries, t, hiddenCount, minGainPct) : upcomingList(entries, t, hiddenCount, minGainPct);
    return { text, keyboard: entries.length ? listKeyboard(entries.map((e) => e.ipo), origin, t) : undefined };
  }

  // ── Group membership ─────────────────────────────────────────────────────
  bot.on('my_chat_member', async (ctx) => {
    const chat = ctx.chat;
    if (!isGroupChat(chat.type)) return;
    const { old_chat_member: before, new_chat_member: after } = ctx.myChatMember;
    const chatId = BigInt(chat.id);
    if (isPresent(after)) {
      await registerGroup(db, chatId, chatTitle(ctx));
      if (!isPresent(before)) await ctx.reply(welcomeCard(username(ctx)), HTML);
    } else if (after.status === 'left' || after.status === 'kicked') {
      await deactivateGroup(db, chatId);
    }
  });

  bot.on('message:migrate_to_chat_id', async (ctx) => {
    await migrateGroup(db, BigInt(ctx.chat.id), BigInt(ctx.message.migrate_to_chat_id));
  });

  // ── Commands ─────────────────────────────────────────────────────────────
  bot.command('start', async (ctx) => {
    const payload = (ctx.match ?? '').trim();
    if (ctx.chat.type === 'private' && payload.startsWith('remind_')) {
      await handleRemindDeepLink(ctx, payload.slice('remind_'.length));
      return;
    }
    if (isGroupChat(ctx.chat.type)) {
      await settingsFor(ctx);
      await ctx.reply(welcomeCard(username(ctx)), HTML);
      return;
    }
    const kb = new InlineKeyboard().url('➕ Add me to a group', `https://t.me/${ctx.me.username}?startgroup=true`);
    await ctx.reply(`${welcomeCard(null)}\n\n${helpText()}`, { ...HTML, reply_markup: kb });
  });

  bot.command('help', (ctx) => ctx.reply(helpText(), HTML));

  bot.command('open', async (ctx) => {
    const { text, keyboard } = await renderList('o', await settingsFor(ctx));
    await ctx.reply(text, { ...HTML, reply_markup: keyboard });
  });

  bot.command('upcoming', async (ctx) => {
    const { text, keyboard } = await renderList('u', await settingsFor(ctx));
    await ctx.reply(text, { ...HTML, reply_markup: keyboard });
  });

  bot.command('gmp', async (ctx) => {
    const settings = await settingsFor(ctx);
    const ipos = await listByStatus(db, ['OPEN', 'UPCOMING']);
    const { entries, hiddenCount } = toEntries(ipos, settings);
    await ctx.reply(gmpLeaderboard(entries, hiddenCount, settings?.minGainPct ?? 0), HTML);
  });

  bot.command('closed', async (ctx) => {
    const settings = await settingsFor(ctx);
    const ipos = await listRecentlyClosed(db, now());
    const { entries, hiddenCount } = toEntries(ipos, settings);
    await ctx.reply(closedList(entries, hiddenCount, settings?.minGainPct ?? 0), HTML);
  });

  /** Shared guard for admin-only commands. Returns the group settings, or null after replying. */
  async function adminGroup(ctx: Context, command: string): Promise<GroupSettings | null> {
    if (!ctx.chat || !isGroupChat(ctx.chat.type)) {
      await ctx.reply(`Use /${command} inside a group where I'm a member.`);
      return null;
    }
    if (!(await senderIsAdmin(ctx))) {
      await ctx.reply(NOT_ADMIN_WARNING);
      return null;
    }
    return settingsFor(ctx);
  }

  bot.command(['setgain', 'setgmp', 'set'], async (ctx) => {
    const group = await adminGroup(ctx, 'setgain');
    if (!group) return;
    const raw = (ctx.match ?? '').trim();
    const current = group.minGainPct > 0 ? `${group.minGainPct}%` : 'off';
    if (!raw) {
      await ctx.reply(
        [
          `🎯 <b>GMP threshold</b>: <b>${current}</b> (${group.filterMode})`,
          'Tap a preset below, or send:',
          '• <code>/set 20</code> — set minimum GMP to 20%',
          '• <code>/set 20 strict</code> — hide IPOs below 20% GMP',
          '• <code>/set off</code> — disable threshold',
        ].join('\n'),
        { ...HTML, reply_markup: gainQuickKeyboard(group) },
      );
      return;
    }
    const parsed = parseGainCommand(raw);
    if (!parsed) {
      await ctx.reply(
        `Usage: <code>/setgain 25</code> or <code>/set 25 strict</code> — minimum GMP % (0 or <code>off</code> disables).\nCurrent: <b>${current}</b> (${group.filterMode})`,
        { ...HTML, reply_markup: gainQuickKeyboard(group) },
      );
      return;
    }
    const patch = {
      minGainPct: parsed.minGainPct,
      ...(parsed.filterMode ? { filterMode: parsed.filterMode } : {}),
    };
    const updated = await updateGroupSettings(db, group.chatId, patch);
    const value = updated.minGainPct;
    const modeNote =
      value === 0
        ? 'Threshold off: every Mainboard IPO is posted.'
        : updated.filterMode === 'STRICT'
          ? `STRICT mode: IPOs below ${value}% GMP will not be posted.`
          : `HIGHLIGHT mode: IPOs at or above ${value}% GMP get 🔥. Switch to STRICT below to hide the rest.`;
    await ctx.reply(`🎯 Minimum GMP gain set to <b>${value > 0 ? `${value}%` : 'off'}</b>.\n${modeNote}`, {
      ...HTML,
      reply_markup: gainModeToggleKeyboard(updated),
    });
  });

  bot.command('settings', async (ctx) => {
    const group = await adminGroup(ctx, 'settings');
    if (!group) return;
    await ctx.reply(settingsText(group), { ...HTML, reply_markup: settingsKeyboard(group) });
  });

  bot.command('pin', async (ctx) => {
    const group = await adminGroup(ctx, 'pin');
    if (!group) return;
    const arg = (ctx.match ?? '').trim().toLowerCase();
    const next = arg === 'on' ? true : arg === 'off' ? false : !group.autoPinActive;
    await updateGroupSettings(db, group.chatId, { autoPinActive: next });
    const warning = next && !(await botCanPin(ctx)) ? "\n⚠️ Make me an admin with the 'Pin messages' permission." : '';
    await ctx.reply(`📌 Auto-pin of the daily digest is now <b>${next ? 'on' : 'off'}</b>.${warning}`, HTML);
  });

  async function botCanPin(ctx: Context): Promise<boolean> {
    if (!ctx.chat) return false;
    try {
      const me = await ctx.api.getChatMember(ctx.chat.id, ctx.me.id);
      return me.status === 'creator' || (me.status === 'administrator' && me.can_pin_messages === true);
    } catch {
      return false;
    }
  }

  // ── Inline buttons ───────────────────────────────────────────────────────
  bot.callbackQuery(/^d:([\w-]+):([cou])$/, async (ctx) => {
    const ipo = await getIpo(db, ctx.match[1]!);
    if (!ipo) return ctx.answerCallbackQuery({ text: 'This IPO is no longer tracked.' });
    const t = now();
    await safeEdit(ctx, ipoDetails(ipo, t), detailsKeyboard(ipo, ctx.match[2] as Origin, t));
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^b:([\w-]+):([cou])$/, async (ctx) => {
    const origin = ctx.match[2] as Origin;
    const settings = await settingsFor(ctx);
    if (origin === 'c') {
      const ipo = await getIpo(db, ctx.match[1]!);
      if (!ipo) return ctx.answerCallbackQuery({ text: 'This IPO is no longer tracked.' });
      const t = now();
      const highlight = settings ? evaluateThreshold(ipo, settings).highlight : false;
      await safeEdit(ctx, ipoCard({ ipo, highlight }, t), ipoCardKeyboard(ipo, t));
    } else {
      const { text, keyboard } = await renderList(origin, settings);
      await safeEdit(ctx, text, keyboard);
    }
    await ctx.answerCallbackQuery();
  });

  bot.callbackQuery(/^r:([\w-]+)$/, async (ctx) => {
    const ipoId = ctx.match[1]!;
    const ipo = await getIpo(db, ipoId);
    const t = now();
    if (!ipo || !canRemind(ipo, t)) {
      return ctx.answerCallbackQuery({ text: 'This IPO is closed, so no reminder is needed.' });
    }
    const userId = ctx.from.id;
    const result = await createReminder(db, BigInt(userId), ipoId, ipo.closeDate!, t);

    // Can we DM this user? Bots may only message users who have started a private chat.
    let reachable = true;
    try {
      await ctx.api.sendChatAction(userId, 'typing');
    } catch (err) {
      if (!isForbidden(err) && !(err instanceof GrammyError && err.error_code === 400)) throw err;
      reachable = false;
    }
    if (!reachable) {
      // Opens a private chat with the bot; /start remind_<id> then confirms the reminder.
      const name = username(ctx);
      return ctx.answerCallbackQuery(
        name
          ? { url: deepLink(name, `remind_${ipoId}`) }
          : { text: 'Start a private chat with me first, then tap the button again.', show_alert: true },
      );
    }
    if (result === 'exists') {
      return ctx.answerCallbackQuery({ text: `🔔 You already have a reminder for ${ipo.companyName}.` });
    }
    await ctx.api.sendMessage(userId, reminderConfirmation(ipo, t), HTML);
    return ctx.answerCallbackQuery({ text: `🔔 Reminder set! I'll DM you 3h before ${ipo.companyName} closes.` });
  });

  async function handleRemindDeepLink(ctx: Context, ipoId: string) {
    const ipo = await getIpo(db, ipoId);
    const t = now();
    if (!ipo) {
      await ctx.reply('I could not find that IPO. Try /open for the current list.');
      return;
    }
    if (!canRemind(ipo, t)) {
      await ctx.reply(`${escapeHtml(ipo.companyName)} has already closed, so no reminder is needed.`, HTML);
      return;
    }
    await createReminder(db, BigInt(ctx.from!.id), ipoId, ipo.closeDate!, t);
    await ctx.reply(reminderConfirmation(ipo, t), HTML);
  }

  function reminderConfirmation(ipo: IpoView, t: Date): string {
    const remindAt = new Date(Math.max(ipo.closeDate!.getTime() - REMINDER_LEAD_MS, t.getTime()));
    return [
      `✅ <b>Reminder confirmed</b> for <b>${escapeHtml(ipo.companyName)}</b>.`,
      `I'll DM you around ${formatIstDate(remindAt)}, ${formatIstTime(remindAt)} IST (3 hours before close).`,
      formatCloseCountdown(ipo.closeDate, t),
    ].join('\n');
  }

  bot.callbackQuery(/^s:(mode|digest|pin|done|g:\d{1,3})$/, async (ctx) => {
    const chat = ctx.chat;
    if (!chat || !isGroupChat(chat.type)) return ctx.answerCallbackQuery();
    if (!(await isChatAdmin(ctx.api, chat.id, ctx.from.id))) {
      return ctx.answerCallbackQuery({ text: NOT_ADMIN_WARNING, show_alert: true });
    }
    const group = await getOrCreateGroup(db, BigInt(chat.id), chatTitle(ctx));
    const action = ctx.match[1]!;
    if (action === 'done') {
      await safeEdit(ctx, `${settingsText(group)}\n\n✅ Saved.`);
      return ctx.answerCallbackQuery({ text: 'Settings saved' });
    }
    let toast: string | undefined;
    const patch =
      action === 'mode'
        ? { filterMode: group.filterMode === 'STRICT' ? ('HIGHLIGHT' as const) : ('STRICT' as const) }
        : action === 'digest'
          ? { dailyDigestEnabled: !group.dailyDigestEnabled }
          : action === 'pin'
            ? { autoPinActive: !group.autoPinActive }
            : { minGainPct: Number(action.slice(2)) };
    if ('autoPinActive' in patch && patch.autoPinActive && !(await botCanPin(ctx))) {
      toast = "Auto-pin on, but I need admin rights with 'Pin messages'.";
    }
    const updated = await updateGroupSettings(db, group.chatId, patch);
    await safeEdit(ctx, settingsText(updated), settingsKeyboard(updated));
    return ctx.answerCallbackQuery(toast ? { text: toast, show_alert: true } : { text: 'Updated' });
  });

  bot.on('callback_query:data', (ctx) => ctx.answerCallbackQuery());

  bot.catch((err) => {
    console.error('[bot] update failed', { updateId: err.ctx.update.update_id, error: String(err.error) });
  });

  return bot;
}
