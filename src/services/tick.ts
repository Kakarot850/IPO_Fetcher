import type { Api } from 'grammy';
import { ipoCardKeyboard } from '../bot/keyboards';
import type { Db } from '../db';
import { loadAlertKeys } from '../repo/alerts';
import { listActiveGroups } from '../repo/groups';
import { listTrackedIpos } from '../repo/ipos';
import { claimReminder, findDueReminders, releaseReminder } from '../repo/reminders';
import { scrapeMainboardIpos, type ScrapeOptions } from '../scraper';
import type { FetchText } from '../scraper/http';
import { classifyTelegramError, dispatchAlerts, runPool, sendWithRetry, type DispatchStats } from './dispatcher';
import { planAlerts, plannerBuckets } from './planner';
import { refreshStatuses, syncIpos } from './sync';
import { reminderDm } from './templates';
import { DAY_MS } from './time';

export interface TickDeps {
  db: Db;
  api: Pick<Api, 'sendMessage' | 'pinChatMessage' | 'unpinChatMessage'>;
  now?: () => Date;
  fetchText?: FetchText;
  scrape?: Pick<ScrapeOptions, 'gmpUrl' | 'subscriptionUrl' | 'detailLimit'>;
  /** Total time budget for this invocation (keep below the function's maxDuration). */
  budgetMs?: number;
  skipScrape?: boolean;
  sleepFn?: (ms: number) => Promise<unknown>;
}

export interface TickSummary {
  now: string;
  scrape: { ok: boolean; mainboard: number; skippedSme: number; created: number; warnings: string[]; error?: string };
  statusChanges: number;
  planned: number;
  dispatch: DispatchStats;
  reminders: { sent: number; failed: number };
  durationMs: number;
}

/**
 * One idempotent cron tick: scrape → sync → plan windowed alerts → claim & send → DM reminders.
 * Safe to run every few minutes, concurrently, or retried: every send is guarded by a DB claim.
 * A scrape failure does not block alerts; they go out from the last stored data.
 */
export async function runTick(deps: TickDeps): Promise<TickSummary> {
  const started = Date.now();
  const deadline = started + (deps.budgetMs ?? 45_000);
  const now = (deps.now ?? (() => new Date()))();
  const { db } = deps;

  const summary: TickSummary = {
    now: now.toISOString(),
    scrape: { ok: false, mainboard: 0, skippedSme: 0, created: 0, warnings: [] },
    statusChanges: 0,
    planned: 0,
    dispatch: { sent: 0, alreadyClaimed: 0, failed: 0, deferred: 0, deactivated: 0 },
    reminders: { sent: 0, failed: 0 },
    durationMs: 0,
  };

  // 1. Scrape & sync.
  if (!deps.skipScrape) {
    try {
      const known = await db.ipo.findMany({
        where: { status: { in: ['UPCOMING', 'OPEN', 'CLOSED', 'ALLOTTED'] } },
        select: { ipoId: true, registrarName: true },
      });
      const complete = new Set(known.filter((k) => k.registrarName).map((k) => k.ipoId));
      const scraped = await scrapeMainboardIpos({
        now,
        fetchText: deps.fetchText,
        needsDetail: (id) => !complete.has(id),
        ...deps.scrape,
      });
      const synced = await syncIpos(db, scraped.ipos, now);
      summary.scrape = {
        ok: true,
        mainboard: synced.upserted,
        skippedSme: scraped.skippedSme,
        created: synced.created.length,
        warnings: scraped.warnings,
      };
    } catch (err) {
      summary.scrape.error = String(err);
      console.error('[tick] scrape/sync failed; continuing with stored data', err);
    }
  }
  summary.statusChanges = await refreshStatuses(db, now);

  // 2. Plan windowed alerts.
  const [ipos, groups] = await Promise.all([listTrackedIpos(db, now), listActiveGroups(db)]);
  const { types, buckets } = plannerBuckets(now);
  const sentKeys = await loadAlertKeys(db, types, buckets);
  const plans = planAlerts({ ipos, groups, now, sentKeys });
  summary.planned = plans.length;

  // 3. Claim & send.
  summary.dispatch = await dispatchAlerts(plans, {
    db,
    api: deps.api,
    deadline,
    lastPinned: new Map(groups.map((g) => [g.chatId, g.lastPinnedMessageId])),
    sleepFn: deps.sleepFn,
  });

  // 4. Private DM reminders (3h before close).
  summary.reminders = await sendDueReminders(deps, now, deadline);

  // 5. Housekeeping: keep the free-tier database small.
  if (Date.now() < deadline) await pruneOldRows(db, now).catch((err) => console.warn('[tick] prune failed', err));

  summary.durationMs = Date.now() - started;
  return summary;
}

async function sendDueReminders(deps: TickDeps, now: Date, deadline: number) {
  const { db } = deps;
  const result = { sent: 0, failed: 0 };
  const due = await findDueReminders(db, now);
  if (!due.length) return result;
  const ipos = await db.ipo.findMany({ where: { ipoId: { in: [...new Set(due.map((d) => d.ipoId))] } } });
  const byId = new Map(ipos.map((i) => [i.ipoId, i]));

  await runPool(due, 4, async (reminder) => {
    if (Date.now() >= deadline) return;
    if (!(await claimReminder(db, reminder.id, now))) return;
    const ipo = byId.get(reminder.ipoId);
    if (!ipo || !ipo.closeDate || ipo.closeDate <= now) return; // closed: drop silently
    try {
      await sendWithRetry(
        deps.api,
        Number(reminder.userId),
        reminderDm(ipo, now),
        { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: ipoCardKeyboard(ipo, now) },
        { deadline, sleepFn: deps.sleepFn },
      );
      result.sent++;
    } catch (err) {
      result.failed++;
      const kind = classifyTelegramError(err).kind;
      if (kind === 'transient' || kind === 'rate_limited') await releaseReminder(db, reminder.id);
      // forbidden (user blocked the bot) / bad request: keep it marked sent
    }
  });
  return result;
}

async function pruneOldRows(db: Db, now: Date) {
  const cutoff = new Date(now.getTime() - 45 * DAY_MS);
  await Promise.all([
    db.alertLog.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    db.dmReminder.deleteMany({ where: { remindAt: { lt: cutoff } } }),
    db.gmpHistory.deleteMany({ where: { capturedAt: { lt: new Date(now.getTime() - 120 * DAY_MS) } } }),
  ]);
}
