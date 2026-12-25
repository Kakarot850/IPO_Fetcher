import { beforeEach, describe, expect, it } from 'vitest';
import { createBot } from '../src/bot/bot';
import { fromIst } from '../src/services/time';
import { createFakeDb, seedIpo, type FakeDb } from './helpers/fake-db';
import {
  BOT_INFO,
  callbackUpdate,
  commandUpdate,
  installFakeTelegram,
  myChatMemberUpdate,
} from './helpers/fake-telegram';
import { makeIpo } from './fixtures/ipo';

const NOW = fromIst(2026, 12, 2, 10, 35);
const ADMIN = 1;
const MEMBER = 2;

function setup(opts: Parameters<typeof installFakeTelegram>[1] = {}) {
  const db = createFakeDb();
  const bot = createBot('123:TEST', { db: db as never, now: () => NOW }, BOT_INFO as never);
  const tg = installFakeTelegram(bot.api, { admins: [ADMIN], ...opts });
  const send = (update: unknown) => bot.handleUpdate(update as never);
  return { db, bot, tg, send };
}

describe('group registration', () => {
  it('registers the group and posts a welcome card when added', async () => {
    const { db, tg, send } = setup();
    await send(myChatMemberUpdate('left', 'member'));
    expect(db.group.rows).toHaveLength(1);
    expect(db.group.rows[0]).toMatchObject({ chatId: -1001n, isActive: true, title: 'IPO Traders' });
    expect(tg.sent()[0]!.payload.text).toContain('Mainboard IPO Tracker is ready');
  });

  it('does not re-send the welcome on promotion and deactivates on removal', async () => {
    const { db, tg, send } = setup();
    await send(myChatMemberUpdate('left', 'member'));
    await send(myChatMemberUpdate('member', 'administrator'));
    expect(tg.sent()).toHaveLength(1);
    await send(myChatMemberUpdate('administrator', 'kicked'));
    expect(db.group.rows[0]!.isActive).toBe(false);
  });
});

describe('admin-only commands', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it('rejects /setgain from non-admins', async () => {
    await ctx.send(commandUpdate('/setgain 25', { userId: MEMBER }));
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('Only group admins');
    expect(ctx.db.group.rows[0]?.minGainPct ?? 0).toBe(0);
  });

  it('lets admins set the threshold via /setgain, /set, /setgmp and mixed case', async () => {
    await ctx.send(commandUpdate('/setgain 25', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]!.minGainPct).toBe(25);
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('<b>25%</b>');
    expect(JSON.stringify(ctx.tg.last('sendMessage')!.payload.reply_markup)).toContain('s:mode');

    await ctx.send(commandUpdate('/set 15', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]!.minGainPct).toBe(15);

    await ctx.send(commandUpdate('/setgmp 20 strict', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]).toMatchObject({ minGainPct: 20, filterMode: 'STRICT' });

    await ctx.send(commandUpdate('/Set 30', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]!.minGainPct).toBe(30);

    await ctx.send(commandUpdate('/SETGAIN off', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]!.minGainPct).toBe(0);
  });

  it('shows interactive preset buttons when /setgain or /setgain@bot has no argument', async () => {
    await ctx.send(commandUpdate('/setgain@ipo_test_bot', { userId: ADMIN }));
    const msg = ctx.tg.last('sendMessage')!.payload;
    expect(msg.text).toContain('GMP threshold');
    expect(JSON.stringify(msg.reply_markup)).toContain('s:g:15');
    expect(JSON.stringify(msg.reply_markup)).toContain('s:mode');
  });

  it('shows usage and quick buttons on invalid input', async () => {
    await ctx.send(commandUpdate('/setgain lots', { userId: ADMIN }));
    const msg = ctx.tg.last('sendMessage')!.payload;
    expect(msg.text).toContain('Usage');
    expect(JSON.stringify(msg.reply_markup)).toContain('s:g:20');
  });

  it('opens /settings with a toggle keyboard for admins only', async () => {
    await ctx.send(commandUpdate('/settings', { userId: MEMBER }));
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('Only group admins');
    await ctx.send(commandUpdate('/settings', { userId: ADMIN }));
    const msg = ctx.tg.last('sendMessage')!.payload;
    expect(msg.text).toContain('Settings');
    expect(JSON.stringify(msg.reply_markup)).toContain('s:mode');
  });

  it('settings toggles are admin-guarded and persist', async () => {
    await ctx.send(callbackUpdate('s:mode', { userId: MEMBER }));
    expect(ctx.tg.last('answerCallbackQuery')!.payload).toMatchObject({ show_alert: true });
    await ctx.send(callbackUpdate('s:mode', { userId: ADMIN }));
    await ctx.send(callbackUpdate('s:digest', { userId: ADMIN }));
    await ctx.send(callbackUpdate('s:g:30', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]).toMatchObject({ filterMode: 'STRICT', dailyDigestEnabled: false, minGainPct: 30 });
    expect(ctx.tg.last('editMessageText')!.payload.text).toContain('STRICT');
  });

  it('warns when auto-pin is enabled without pin rights', async () => {
    await ctx.send(commandUpdate('/pin on', { userId: ADMIN }));
    expect(ctx.db.group.rows[0]!.autoPinActive).toBe(true);
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('Pin messages');
  });
});

describe('IPO commands and inline buttons', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
    seedIpo(ctx.db, makeIpo());
    seedIpo(
      ctx.db,
      makeIpo({
        ipoId: 'upco-1',
        companyName: 'Upco & Co',
        status: 'UPCOMING',
        openDate: fromIst(2026, 12, 5, 10),
        closeDate: fromIst(2026, 12, 9, 17),
        gmpPercentage: 40,
      }),
    );
  });

  it('/open lists open IPOs with live countdown and per-IPO buttons', async () => {
    await ctx.send(commandUpdate('/open'));
    const msg = ctx.tg.last('sendMessage')!.payload;
    expect(msg.parse_mode).toBe('HTML');
    expect(msg.text).toContain('<b>DECCAN RUBBER</b>');
    expect(msg.text).not.toContain('UPCO');
    expect(msg.text).toContain('⏳ Closes in: 1d 6h 25m');
    expect(JSON.stringify(msg.reply_markup)).toContain('d:deccan-rubber-3004:o');
    expect(JSON.stringify(msg.reply_markup)).toContain('r:deccan-rubber-3004');
  });

  it('/upcoming escapes names; /gmp ranks by GMP %', async () => {
    await ctx.send(commandUpdate('/upcoming'));
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('UPCO &amp; CO');
    await ctx.send(commandUpdate('/gmp'));
    const text: string = ctx.tg.last('sendMessage')!.payload.text;
    expect(text.indexOf('UPCO')).toBeLessThan(text.indexOf('DECCAN'));
  });

  it('highlights IPOs meeting the group threshold and hides others in STRICT mode', async () => {
    await ctx.send(commandUpdate('/setgain 30', { userId: ADMIN }));
    await ctx.send(commandUpdate('/gmp'));
    const text: string = ctx.tg.last('sendMessage')!.payload.text;
    expect(text).toContain('🔥 <b>UPCO &amp; CO</b>');
    expect(text).not.toContain('🔥 <b>DECCAN');

    await ctx.send(commandUpdate('/set 30 strict', { userId: ADMIN }));
    await ctx.send(commandUpdate('/open'));
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('1 hidden in STRICT mode');
    await ctx.send(commandUpdate('/upcoming'));
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('UPCO &amp; CO');
    await ctx.send(commandUpdate('/gmp'));
    const strictGmp: string = ctx.tg.last('sendMessage')!.payload.text;
    expect(strictGmp).toContain('UPCO &amp; CO');
    expect(strictGmp).not.toContain('DECCAN RUBBER');
    expect(strictGmp).toContain('STRICT mode');

    seedIpo(
      ctx.db,
      makeIpo({
        ipoId: 'closed-low',
        companyName: 'Closed Low',
        status: 'CLOSED',
        closeDate: fromIst(2026, 12, 1, 17),
        gmpPercentage: 5,
      }),
    );
    await ctx.send(commandUpdate('/closed'));
    const strictClosed: string = ctx.tg.last('sendMessage')!.payload.text;
    expect(strictClosed).not.toContain('CLOSED LOW');
    expect(strictClosed).toContain('1 hidden in STRICT mode');
  });

  it('details button edits the message in place, back restores the list', async () => {
    await ctx.send(callbackUpdate('d:deccan-rubber-3004:o'));
    const edit = ctx.tg.last('editMessageText')!.payload;
    expect(edit.text).toContain('QIB: 98.12x');
    expect(edit.text).toContain('KFin Technologies');
    expect(JSON.stringify(edit.reply_markup)).toContain('b:deccan-rubber-3004:o');
    await ctx.send(callbackUpdate('b:deccan-rubber-3004:o'));
    expect(ctx.tg.last('editMessageText')!.payload.text).toContain('Open Mainboard IPOs');
    expect(ctx.tg.sent()).toHaveLength(0); // no new messages, edits only
  });

  it('remind button registers a DM reminder 3h before close', async () => {
    await ctx.send(callbackUpdate('r:deccan-rubber-3004', { userId: 9 }));
    expect(ctx.db.dmReminder.rows).toHaveLength(1);
    expect(ctx.db.dmReminder.rows[0]!.remindAt).toEqual(fromIst(2026, 12, 3, 14));
    expect(ctx.tg.last('sendMessage')!.payload.chat_id).toBe(9);
    expect(ctx.tg.last('answerCallbackQuery')!.payload.text).toContain('Reminder set');
    await ctx.send(callbackUpdate('r:deccan-rubber-3004', { userId: 9 }));
    expect(ctx.db.dmReminder.rows).toHaveLength(1);
    expect(ctx.tg.last('answerCallbackQuery')!.payload.text).toContain('already have');
  });

  it('falls back to a deep link when the user never started the bot', async () => {
    const blocked = setup({ forbidden: [9] });
    seedIpo(blocked.db, makeIpo());
    await blocked.send(callbackUpdate('r:deccan-rubber-3004', { userId: 9 }));
    expect(blocked.tg.last('answerCallbackQuery')!.payload.url).toBe(
      'https://t.me/ipo_test_bot?start=remind_deccan-rubber-3004',
    );
  });

  it('/start remind_<id> in private confirms the reminder', async () => {
    await ctx.send(commandUpdate('/start remind_deccan-rubber-3004', { private: true, userId: 9 }));
    expect(ctx.db.dmReminder.rows).toHaveLength(1);
    expect(ctx.tg.last('sendMessage')!.payload.text).toContain('Reminder confirmed');
  });
});
