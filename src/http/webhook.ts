import type { Update } from 'grammy/types';
import { safeEqual } from './auth';

export interface WebhookDeps {
  secret: string | undefined;
  handleUpdate: (update: Update) => Promise<void>;
  /** Hands unfinished work to the platform (Vercel `waitUntil`) after we respond. */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** How long to wait for the update before answering 200 anyway. */
  softTimeoutMs?: number;
}

/**
 * Telegram webhook endpoint logic:
 * 1. Rejects requests without the correct X-Telegram-Bot-Api-Secret-Token (401).
 * 2. Processes the update, but answers 200 no later than `softTimeoutMs` so Telegram
 *    never re-delivers it; slow work continues via waitUntil.
 * 3. Handler errors are logged and still answered with 200 (a retry would hit the same error).
 */
export async function handleWebhookRequest(request: Request, deps: WebhookDeps): Promise<Response> {
  if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
  const token = request.headers.get('x-telegram-bot-api-secret-token');
  if (!safeEqual(token, deps.secret)) return new Response('Unauthorized', { status: 401 });

  let update: Update;
  try {
    update = (await request.json()) as Update;
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  if (typeof update?.update_id !== 'number') return new Response('Bad Request', { status: 400 });

  const work = deps.handleUpdate(update).catch((err: unknown) => {
    console.error('[webhook] update failed', { updateId: update.update_id, error: String(err) });
  });
  let timer: NodeJS.Timeout | undefined;
  const finishedInTime = await Promise.race([
    work.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), deps.softTimeoutMs ?? 8000);
    }),
  ]);
  clearTimeout(timer);
  if (!finishedInTime) deps.waitUntil?.(work);
  return Response.json({ ok: true });
}
