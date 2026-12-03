/**
 * Registers the Vercel deployment as the bot's webhook and publishes the command menu.
 *
 *   npm run set-webhook -- https://your-app.vercel.app
 *   npm run set-webhook -- --info      (show current webhook status)
 *   npm run set-webhook -- --delete    (remove the webhook)
 *
 * Reads BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and (optionally) PUBLIC_URL from the environment or `.env`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { Api } from 'grammy';

function loadDotEnv(path = '.env') {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]!]) continue;
    process.env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
  }
}

const COMMANDS = [
  { command: 'open', description: 'Open Mainboard IPOs with live countdowns' },
  { command: 'upcoming', description: 'Mainboard IPOs opening soon' },
  { command: 'gmp', description: 'GMP leaderboard (Mainboard)' },
  { command: 'closed', description: 'Recently closed: allotment & listing' },
  { command: 'setgain', description: 'Admin: minimum GMP % threshold' },
  { command: 'settings', description: 'Admin: mode, digests, auto-pin' },
  { command: 'help', description: 'How the bot works' },
];

async function main() {
  loadDotEnv();
  const token = process.env.BOT_TOKEN;
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!token) throw new Error('BOT_TOKEN is not set');
  const api = new Api(token);
  const arg = process.argv[2];

  if (arg === '--info') {
    console.log(await api.getWebhookInfo());
    return;
  }
  if (arg === '--delete') {
    await api.deleteWebhook();
    console.log('Webhook deleted.');
    return;
  }

  if (!secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
    throw new Error('TELEGRAM_WEBHOOK_SECRET must be 1-256 chars of A-Z, a-z, 0-9, _ or -');
  }
  const base = (arg ?? process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(base)) {
    throw new Error('Pass the deployment URL: npm run set-webhook -- https://your-app.vercel.app (or set PUBLIC_URL)');
  }
  const url = `${base}/api/webhook`;

  await api.setWebhook(url, {
    secret_token: secret,
    allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    max_connections: 10,
  });
  await api.setMyCommands(COMMANDS);
  await api.setMyCommands(COMMANDS, { scope: { type: 'all_group_chats' } });

  const me = await api.getMe();
  const info = await api.getWebhookInfo();
  console.log(`✅ Webhook set for @${me.username}`);
  console.log(`   url:              ${info.url}`);
  console.log(`   pending updates:  ${info.pending_update_count}`);
  if (info.last_error_message) console.log(`   last error:       ${info.last_error_message}`);
  console.log(`\nTip: set BOT_USERNAME=${me.username} in Vercel for deep links.`);
}

main().catch((err) => {
  console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
