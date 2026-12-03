import type { Bot } from 'grammy';
import { requireEnv } from '../config';
import { getDb } from '../db';
import { createBot } from './bot';

/**
 * Lazily builds the bot for this warm instance. The only thing reused across invocations is
 * the bot's own identity (getMe), which grammy needs before handling updates; all
 * application state lives in Postgres.
 */
const holder = globalThis as unknown as { __bot?: Promise<Bot> };

export function getBot(): Promise<Bot> {
  if (!holder.__bot) {
    holder.__bot = (async () => {
      const bot = createBot(requireEnv('BOT_TOKEN'), { db: getDb() });
      await bot.init();
      return bot;
    })().catch((err) => {
      holder.__bot = undefined; // retry init on the next invocation
      throw err;
    });
  }
  return holder.__bot;
}
