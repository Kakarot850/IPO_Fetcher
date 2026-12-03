import { waitUntil } from '@vercel/functions';
import { getBot } from '../src/bot/instance';
import { handleWebhookRequest } from '../src/http/webhook';

/** POST /api/webhook — Telegram updates (secured by X-Telegram-Bot-Api-Secret-Token). */
export async function POST(request: Request): Promise<Response> {
  return handleWebhookRequest(request, {
    secret: process.env.TELEGRAM_WEBHOOK_SECRET,
    handleUpdate: async (update) => {
      const bot = await getBot();
      await bot.handleUpdate(update);
    },
    waitUntil,
  });
}

export function GET(): Response {
  return new Response('Method Not Allowed', { status: 405 });
}
