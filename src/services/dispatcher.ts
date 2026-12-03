import { GrammyError, HttpError, type Api } from 'grammy';
import type { Db } from '../db';
import { claimAlert, recordAlertMessageId, releaseAlert } from '../repo/alerts';
import { deactivateGroup, migrateGroup, updateGroupSettings } from '../repo/groups';
import type { PlannedAlert } from './planner';

export type SendFailure = 'rate_limited' | 'forbidden' | 'migrated' | 'bad_request' | 'transient';

export interface ClassifiedError {
  kind: SendFailure;
  retryAfterSec?: number;
  migrateTo?: number;
}

/** Maps Bot API errors to how the dispatcher should react. */
export function classifyTelegramError(err: unknown): ClassifiedError {
  if (err instanceof GrammyError) {
    if (err.error_code === 429) return { kind: 'rate_limited', retryAfterSec: err.parameters.retry_after ?? 5 };
    if (err.error_code === 403) return { kind: 'forbidden' };
    if (err.parameters.migrate_to_chat_id) return { kind: 'migrated', migrateTo: err.parameters.migrate_to_chat_id };
    if (err.error_code === 400 && /chat not found|group chat was deactivated|not enough rights/i.test(err.description)) {
      return { kind: 'forbidden' };
    }
    if (err.error_code >= 500) return { kind: 'transient' };
    return { kind: 'bad_request' };
  }
  if (err instanceof HttpError) return { kind: 'transient' };
  return { kind: 'transient' };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface SendOptions {
  deadline: number;
  maxRetries?: number;
  /** Longest retry_after we are willing to wait inside one invocation. */
  maxWaitSec?: number;
  sleepFn?: (ms: number) => Promise<unknown>;
}

/** Sends with HTML parse mode, honouring 429 retry_after while time allows. */
export async function sendWithRetry(
  api: Pick<Api, 'sendMessage'>,
  chatId: number | string,
  text: string,
  extra: Parameters<Api['sendMessage']>[2],
  opts: SendOptions,
) {
  const { maxRetries = 2, maxWaitSec = 10, sleepFn = sleep } = opts;
  for (let attempt = 0; ; attempt++) {
    try {
      return await api.sendMessage(chatId, text, extra);
    } catch (err) {
      const c = classifyTelegramError(err);
      const waitMs = (c.retryAfterSec ?? 0) * 1000 + 250;
      const canWait = Date.now() + waitMs < opts.deadline;
      if (c.kind === 'rate_limited' && attempt < maxRetries && (c.retryAfterSec ?? 0) <= maxWaitSec && canWait) {
        await sleepFn(waitMs);
        continue;
      }
      throw err;
    }
  }
}

/** Runs `worker` over items with at most `limit` in flight. */
export async function runPool<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

export interface DispatchStats {
  sent: number;
  alreadyClaimed: number;
  failed: number;
  deferred: number;
  deactivated: number;
}

export interface DispatchDeps {
  db: Pick<Db, 'alertLog' | 'group'>;
  api: Pick<Api, 'sendMessage' | 'pinChatMessage' | 'unpinChatMessage'>;
  deadline: number;
  concurrency?: number;
  /** last pinned message per chat, so auto-pin can unpin the previous digest */
  lastPinned?: Map<bigint, number | null>;
  sleepFn?: (ms: number) => Promise<unknown>;
}

const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };

/**
 * Claim → send → record, per alert. Chats are processed in parallel (bounded), alerts within
 * one chat sequentially to respect Telegram's per-chat limits.
 * - transient failures release the claim so the next tick retries;
 * - permanent failures keep the claim (no retry storm) and kicked/missing chats are deactivated.
 */
export async function dispatchAlerts(plans: PlannedAlert[], deps: DispatchDeps): Promise<DispatchStats> {
  const stats: DispatchStats = { sent: 0, alreadyClaimed: 0, failed: 0, deferred: 0, deactivated: 0 };
  const byChat = new Map<bigint, PlannedAlert[]>();
  for (const p of plans) byChat.set(p.key.chatId, [...(byChat.get(p.key.chatId) ?? []), p]);

  await runPool([...byChat.entries()], deps.concurrency ?? 4, async ([chatId, chatPlans]) => {
    for (const plan of chatPlans) {
      if (Date.now() >= deps.deadline) {
        stats.deferred++;
        continue;
      }
      if (!(await claimAlert(deps.db, plan.key))) {
        stats.alreadyClaimed++;
        continue;
      }
      try {
        const msg = await sendWithRetry(
          deps.api,
          Number(chatId),
          plan.text,
          { ...HTML, reply_markup: plan.keyboard },
          { deadline: deps.deadline, sleepFn: deps.sleepFn },
        );
        stats.sent++;
        await recordAlertMessageId(deps.db, plan.key, msg.message_id).catch(() => undefined);
        if (plan.pin) await pinDigest(deps, chatId, msg.message_id);
      } catch (err) {
        stats.failed++;
        const c = classifyTelegramError(err);
        console.error('[dispatch] send failed', { chatId: String(chatId), type: plan.key.alertType, kind: c.kind, error: String(err) });
        if (c.kind === 'forbidden') {
          await deactivateGroup(deps.db, chatId);
          stats.deactivated++;
          return; // nothing else can be delivered to this chat
        }
        if (c.kind === 'migrated' && c.migrateTo) {
          await migrateGroup(deps.db, chatId, BigInt(c.migrateTo));
          return;
        }
        if (c.kind === 'transient' || c.kind === 'rate_limited') await releaseAlert(deps.db, plan.key);
        // bad_request: keep the claim so a malformed message is not retried every tick
      }
    }
  });
  return stats;
}

async function pinDigest(deps: DispatchDeps, chatId: bigint, messageId: number): Promise<void> {
  const previous = deps.lastPinned?.get(chatId) ?? null;
  try {
    if (previous) await deps.api.unpinChatMessage(Number(chatId), previous).catch(() => undefined);
    await deps.api.pinChatMessage(Number(chatId), messageId, { disable_notification: true });
    await updateGroupSettings(deps.db, chatId, { lastPinnedMessageId: messageId });
  } catch (err) {
    console.warn('[dispatch] pin failed (bot needs Pin messages right)', { chatId: String(chatId), error: String(err) });
  }
}
