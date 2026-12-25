/**
 * Registers a deployment URL as the bot's webhook and publishes the command menu.
 *
 *   npm run set-webhook -- https://your-domain.example.com
 *   npm run set-webhook -- --info      (show current webhook status)
 *   npm run set-webhook -- --delete    (remove the webhook)
 *
 * Reads BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and (optionally) PUBLIC_URL from the environment or `.env`.
 */
import { Api } from 'grammy';
import { syncBotCommands } from '../src/bot/commands';
import { loadDotEnv } from '../src/config';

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
    throw new Error('Pass the deployment URL: npm run set-webhook -- https://your-domain.example.com (or set PUBLIC_URL)');
  }
  const url = `${base}/api/webhook`;

  await api.setWebhook(url, {
    secret_token: secret,
    allowed_updates: ['message', 'callback_query', 'my_chat_member'],
    max_connections: 10,
  });
  await syncBotCommands(api);

  const me = await api.getMe();
  const info = await api.getWebhookInfo();
  console.log(`✅ Webhook set for @${me.username}`);
  console.log(`   url:              ${info.url}`);
  console.log(`   pending updates:  ${info.pending_update_count}`);
  if (info.last_error_message) console.log(`   last error:       ${info.last_error_message}`);
  console.log(`\nTip: set BOT_USERNAME=${me.username} in your environment for deep links.`);
}

main().catch((err) => {
  console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
