/**
 * Offline end-to-end simulation (no database, no Telegram, no network):
 * replays a day of cron ticks and webhook updates against the fixture pages,
 * an in-memory DB and a fake Bot API, and prints every message the bot would send.
 *
 *   npm run simulate
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Api } from 'grammy';
import { createBot } from '../src/bot/bot';
import { handleWebhookRequest } from '../src/http/webhook';
import { runTick } from '../src/services/tick';
import { formatIstTime, fromIst } from '../src/services/time';
import { createFakeDb } from '../tests/helpers/fake-db';
import { BOT_INFO, callbackUpdate, commandUpdate, installFakeTelegram, myChatMemberUpdate } from '../tests/helpers/fake-telegram';

const fixtures = join(__dirname, '..', 'tests', 'fixtures');
const page = (name: string) => readFileSync(join(fixtures, name), 'utf8');
/** The detail fixture belongs to Chandra & Sons; other detail pages come back without data. */
const fetchText = async (url: string) => {
  if (url.includes('live-ipo-gmp')) return page('gmp-table.html');
  if (url.includes('subscription')) return page('subscription-table.html');
  if (url.includes('chandra')) return page('detail-page.html');
  if (url.includes('falcon')) return '<p><a href="/r">Bigshare Services Pvt Ltd</a> is the registrar of the issue.</p>';
  return '<html></html>';
};

const strip = (html: string) => html.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function main() {
  let now = fromIst(2026, 12, 3, 8, 50);
  const db = createFakeDb(() => now);
  const bot = createBot('123:SIM', { db: db as never, now: () => now }, BOT_INFO as never);
  const tg = installFakeTelegram(bot.api, { admins: [1] });
  const cronApi = new Api('123:SIM');
  const cronTg = installFakeTelegram(cronApi);
  const SECRET = 'sim-secret';

  let printed = 0;
  let cronPrinted = 0;
  const flush = (label: string) => {
    const msgs = [
      ...tg.calls.slice(printed).filter((c) => ['sendMessage', 'editMessageText', 'answerCallbackQuery'].includes(c.method)),
      ...cronTg.calls.slice(cronPrinted).filter((c) => c.method === 'sendMessage' || c.method === 'pinChatMessage'),
    ];
    printed = tg.calls.length;
    cronPrinted = cronTg.calls.length;
    console.log(`\n════ ${label} @ ${formatIstTime(now)} IST — ${msgs.length} API call(s)`);
    for (const m of msgs) {
      const body = m.payload.text ? strip(String(m.payload.text)) : JSON.stringify(m.payload);
      console.log(`── ${m.method} → ${m.payload.chat_id ?? m.payload.callback_query_id ?? ''}\n${body}`);
    }
  };

  const webhook = async (update: unknown, token = SECRET) => {
    const res = await handleWebhookRequest(
      new Request('https://sim.vercel.app/api/webhook', {
        method: 'POST',
        headers: { 'x-telegram-bot-api-secret-token': token, 'content-type': 'application/json' },
        body: JSON.stringify(update),
      }),
      { secret: SECRET, handleUpdate: (u) => bot.handleUpdate(u) },
    );
    return res.status;
  };

  console.log('Webhook with wrong secret →', await webhook(commandUpdate('/open'), 'wrong'));
  await webhook(myChatMemberUpdate('left', 'member'));
  flush('Bot added to group');
  await webhook(commandUpdate('/setgain 20', { userId: 2 }));
  await webhook(commandUpdate('/setgain 20', { userId: 1 }));
  flush('/setgain by member, then admin');

  const day: Array<[number, number]> = [[9, 0], [9, 45], [10, 15], [10, 30], [11, 0], [13, 0], [14, 5], [15, 10], [18, 40]];
  for (const [h, m] of day) {
    now = fromIst(2026, 12, 3, h, m);
    if (h === 11) {
      await webhook(commandUpdate('/open'));
      await webhook(callbackUpdate('d:deccan-rubber-3004:o'));
      await webhook(callbackUpdate('r:deccan-rubber-3004', { userId: 99 }));
      await webhook(commandUpdate('/gmp'));
      flush('/open, details button, remind button, /gmp');
      continue;
    }
    const summary = await runTick({ db: db as never, api: cronApi, now: () => now, fetchText, sleepFn: async () => {} });
    flush(`cron tick (planned ${summary.planned}, sent ${summary.dispatch.sent}, DMs ${summary.reminders.sent})`);
  }

  console.log(`\nDB: ${db.ipo.rows.length} IPOs, ${db.alertLog.rows.length} alert_logs, ${db.dmReminder.rows.length} reminders`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
