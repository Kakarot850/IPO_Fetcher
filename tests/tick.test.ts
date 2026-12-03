import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Api } from 'grammy';
import { describe, expect, it, vi } from 'vitest';
import { handleCronRequest } from '../src/http/cron';
import { planAlerts } from '../src/services/planner';
import { runTick, type TickSummary } from '../src/services/tick';
import { fromIst } from '../src/services/time';
import { activeWindow, DIGEST_WINDOWS, URGENCY_WINDOWS, withinActiveHours } from '../src/services/windows';
import { createFakeDb, seedIpo, type FakeDb } from './helpers/fake-db';
import { installFakeTelegram, type FakeTelegramOptions } from './helpers/fake-telegram';
import { makeIpo } from './fixtures/ipo';
import type { GroupSettings } from '../src/domain/types';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const pages = { gmp: fixture('gmp-table.html'), sub: fixture('subscription-table.html'), detail: fixture('detail-page.html') };
const fetchFixtures = async (url: string) =>
  url.includes('live-ipo-gmp') ? pages.gmp : url.includes('subscription') ? pages.sub : pages.detail;

const GROUP_A = -1001;
const GROUP_B = -1002;

function group(over: Partial<GroupSettings> = {}): GroupSettings {
  return {
    chatId: BigInt(GROUP_A),
    minGainPct: 0,
    filterMode: 'HIGHLIGHT',
    dailyDigestEnabled: true,
    autoPinActive: false,
    lastPinnedMessageId: null,
    createdAt: fromIst(2026, 11, 1),
    ...over,
  };
}

describe('time windows', () => {
  it.each([
    [fromIst(2026, 12, 3, 9, 29), null],
    [fromIst(2026, 12, 3, 9, 30), 'MORNING'],
    [fromIst(2026, 12, 3, 11, 29), 'MORNING'],
    [fromIst(2026, 12, 3, 11, 30), null],
    [fromIst(2026, 12, 3, 18, 45), 'EVENING'],
  ])('digest window at %s → %s', (now, slot) => expect(activeWindow(DIGEST_WINDOWS, now)?.slot ?? null).toBe(slot));

  it.each([
    [fromIst(2026, 12, 3, 9, 59), null],
    [fromIst(2026, 12, 3, 10, 0), 'MORNING'],
    [fromIst(2026, 12, 3, 15, 0), 'AFTERNOON'],
    [fromIst(2026, 12, 3, 16, 59), 'AFTERNOON'],
    [fromIst(2026, 12, 3, 17, 0), null],
  ])('urgency window at %s → %s', (now, slot) => expect(activeWindow(URGENCY_WINDOWS, now)?.slot ?? null).toBe(slot));

  it('holds event alerts at night', () => {
    expect(withinActiveHours(fromIst(2026, 12, 3, 7, 59))).toBe(false);
    expect(withinActiveHours(fromIst(2026, 12, 3, 8, 0))).toBe(true);
    expect(withinActiveHours(fromIst(2026, 12, 3, 21, 30))).toBe(false);
  });
});

describe('planAlerts', () => {
  const open = makeIpo(); // closes 3 Dec 17:00 IST
  const upcoming = makeIpo({
    ipoId: 'up-1',
    companyName: 'Up One',
    status: 'UPCOMING',
    openDate: fromIst(2026, 12, 8, 10),
    closeDate: fromIst(2026, 12, 10, 17),
    gmpPercentage: 5,
    firstSeenAt: fromIst(2026, 12, 2, 12),
  });
  const types = (now: Date, g = group(), ipos = [open, upcoming]) =>
    planAlerts({ ipos, groups: [g], now }).map((p) => `${p.key.alertType}:${p.key.ipoId}:${p.key.dateBucket}`);

  it('plans urgency in the 10:00 window plus the morning digest', () => {
    expect(types(fromIst(2026, 12, 3, 10, 15))).toEqual([
      'IPO_OPEN:deccan-rubber-3004:once',
      'CLOSING_URGENCY:deccan-rubber-3004:2026-12-03@1000',
      'NEW_IPO:up-1:once',
      'DIGEST:__digest__:2026-12-03@0930',
    ]);
  });

  it('plans the 15:00 ping, nothing time-windowed at 12:30 or after close', () => {
    expect(types(fromIst(2026, 12, 3, 15, 5))).toContain('CLOSING_URGENCY:deccan-rubber-3004:2026-12-03@1500');
    expect(types(fromIst(2026, 12, 3, 12, 30)).filter((t) => /URGENCY|DIGEST/.test(t))).toEqual([]);
    expect(types(fromIst(2026, 12, 3, 17, 0)).some((t) => t.includes('deccan'))).toBe(false);
  });

  it('only announces IPOs first seen after the group joined', () => {
    const lateGroup = group({ createdAt: fromIst(2026, 12, 2, 18) });
    expect(types(fromIst(2026, 12, 3, 13), lateGroup)).not.toContain('NEW_IPO:up-1:once');
  });

  it('STRICT mode suppresses per-IPO alerts and digest entries below the threshold', () => {
    const strict = group({ minGainPct: 20, filterMode: 'STRICT' });
    const planned = types(fromIst(2026, 12, 3, 10, 15), strict);
    expect(planned.some((t) => t.includes('up-1'))).toBe(false);
    expect(planned).toContain('CLOSING_URGENCY:deccan-rubber-3004:2026-12-03@1000');
    const digest = planAlerts({ ipos: [open, upcoming], groups: [strict], now: fromIst(2026, 12, 3, 10, 15) }).find(
      (p) => p.key.alertType === 'DIGEST',
    )!;
    expect(digest.text).not.toContain('Up One');
  });

  it('respects disabled digests and auto-pin', () => {
    expect(types(fromIst(2026, 12, 3, 9, 45), group({ dailyDigestEnabled: false })).some((t) => t.startsWith('DIGEST'))).toBe(false);
    const pinned = planAlerts({ ipos: [open], groups: [group({ autoPinActive: true })], now: fromIst(2026, 12, 3, 9, 45) });
    expect(pinned.find((p) => p.key.alertType === 'DIGEST')!.pin).toBe(true);
  });

  it('posts listing results only from 10:05 IST on listing day', () => {
    const listed = makeIpo({ status: 'LISTED', listingDate: fromIst(2026, 12, 8), listingPrice: 200, actualListingGainPct: 16.28 });
    expect(types(fromIst(2026, 12, 8, 10, 0), group(), [listed])).toEqual([]);
    expect(types(fromIst(2026, 12, 8, 10, 5), group(), [listed])).toEqual(['LISTING:deccan-rubber-3004:once']);
    expect(types(fromIst(2026, 12, 9, 10, 5), group(), [listed])).toEqual([]);
  });

  it('holds the allotment alert until the registrar link is known (max one day)', () => {
    const allotted = makeIpo({ status: 'ALLOTTED', registrarUrl: null, allotmentDate: fromIst(2026, 12, 4) });
    expect(types(fromIst(2026, 12, 4, 19), group(), [allotted])).toEqual([]);
    expect(types(fromIst(2026, 12, 5, 9), group(), [allotted])).toEqual(['ALLOTMENT:deccan-rubber-3004:once']);
    expect(types(fromIst(2026, 12, 4, 19), group(), [makeIpo({ status: 'ALLOTTED' })])).toEqual([
      'ALLOTMENT:deccan-rubber-3004:once',
    ]);
  });

  it('skips alerts already present in alert_logs', () => {
    const sentKeys = new Set([`${BigInt(GROUP_A)}|deccan-rubber-3004|IPO_OPEN|once`]);
    const planned = planAlerts({ ipos: [open], groups: [group()], now: fromIst(2026, 12, 3, 13), sentKeys });
    expect(planned.map((p) => p.key.alertType)).not.toContain('IPO_OPEN');
  });
});

describe('runTick (simulated end-to-end)', () => {
  function setup(now: Date, tg: FakeTelegramOptions = {}) {
    let clock = now;
    const db = createFakeDb(() => clock);
    const api = new Api('123:TEST');
    const fake = installFakeTelegram(api, tg);
    db.group.rows.push({ ...group(), title: 'A', isActive: true, updatedAt: now });
    const tick = (at: Date = clock, extra: Partial<Parameters<typeof runTick>[0]> = {}) => {
      clock = at;
      return runTick({ db: db as never, api, now: () => at, fetchText: fetchFixtures, sleepFn: async () => {}, ...extra });
    };
    return { db, fake, tick };
  }
  const sentTexts = (fake: ReturnType<typeof installFakeTelegram>) => fake.sent().map((c) => c.payload.text as string);

  it('scrapes Mainboard IPOs only and sends each due alert exactly once', async () => {
    const { db, fake, tick } = setup(fromIst(2026, 12, 3, 10, 15));
    const first = await tick();
    expect(first.scrape).toMatchObject({ ok: true, mainboard: 5, skippedSme: 2 });
    expect(db.ipo.rows.map((r) => r.companyName)).not.toContain('Alpha SME Tools');
    expect(db.gmpHistory.rows.length).toBeGreaterThan(0);

    const texts = sentTexts(fake);
    expect(first.dispatch.sent).toBe(7);
    expect(texts.filter((t) => t.includes('New Mainboard IPO'))).toHaveLength(2);
    expect(texts.some((t) => t.includes('Now open for bidding') && t.includes('DECCAN RUBBER'))).toBe(true);
    expect(texts.some((t) => t.includes('Closing today') && t.includes('UPI mandate'))).toBe(true);
    expect(texts.some((t) => t.includes('Allotment status is live') && t.includes('FALCON ENGINEERING'))).toBe(true);
    expect(texts.some((t) => t.includes('Listing day') && t.includes('GANGA FOODS'))).toBe(true);
    expect(texts.some((t) => t.includes('GMP &amp; Trend Digest'))).toBe(true);
    expect(texts.join('\n')).toContain('CHANDRA &amp; SONS &lt;INDIA&gt;');
    expect(texts.join('\n')).not.toContain('Issue size');

    const again = await tick(fromIst(2026, 12, 3, 10, 30));
    expect(again.dispatch.sent).toBe(0);
    expect(fake.sent()).toHaveLength(7);

    const afternoon = await tick(fromIst(2026, 12, 3, 15, 10));
    expect(afternoon.dispatch.sent).toBe(1); // only the 15:00 closing ping
    expect(sentTexts(fake).at(-1)).toContain('🚨 Closes in: 1h 50m');
  });

  it('overlapping ticks never double-send', async () => {
    const { fake, tick } = setup(fromIst(2026, 12, 3, 10, 15));
    const at = fromIst(2026, 12, 3, 10, 15);
    const results: TickSummary[] = await Promise.all([tick(at), tick(at), tick(at)]);
    expect(results.reduce((n, r) => n + r.dispatch.sent, 0)).toBe(7);
    const keys = fake.sent().map((c) => c.payload.text);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('deactivates kicked groups and keeps delivering to others', async () => {
    const { db, fake, tick } = setup(fromIst(2026, 12, 3, 10, 15), { forbidden: [GROUP_B] });
    db.group.rows.push({ ...group({ chatId: BigInt(GROUP_B) }), title: 'B', isActive: true, updatedAt: new Date() });
    const res = await tick();
    expect(res.dispatch.deactivated).toBe(1);
    expect(db.group.rows.find((g) => g.chatId === BigInt(GROUP_B))!.isActive).toBe(false);
    expect(fake.sent().filter((c) => c.payload.chat_id === GROUP_A)).toHaveLength(7);
  });

  it('waits out 429 retry_after and still delivers', async () => {
    const { tick } = setup(fromIst(2026, 12, 3, 10, 15), { rateLimitedOnce: [GROUP_A] });
    const res = await tick();
    expect(res.dispatch.sent).toBe(7);
    expect(res.dispatch.failed).toBe(0);
  });

  it('releases the claim on transient failures so the next tick retries', async () => {
    const { db, tick } = setup(fromIst(2026, 12, 3, 12, 0));
    const failing = new Api('123:TEST');
    failing.config.use(async () => ({ ok: false, error_code: 502, description: 'Bad Gateway' }) as never);
    const res = await tick(fromIst(2026, 12, 3, 12, 0), { api: failing });
    expect(res.dispatch.failed).toBeGreaterThan(0);
    expect(db.alertLog.rows).toHaveLength(0);
  });

  it('keeps sending from stored data when the source is down', async () => {
    const { db, fake, tick } = setup(fromIst(2026, 12, 3, 10, 15));
    seedIpo(db, makeIpo({ firstSeenAt: fromIst(2026, 11, 20) }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await tick(fromIst(2026, 12, 3, 10, 15), { fetchText: async () => Promise.reject(new Error('503')) });
    spy.mockRestore();
    expect(res.scrape.ok).toBe(false);
    expect(fake.sent().some((c) => String(c.payload.text).includes('Closing today'))).toBe(true);
  });

  it('pins the digest and unpins the previous one when auto-pin is on', async () => {
    const { db, fake, tick } = setup(fromIst(2026, 12, 3, 9, 45));
    Object.assign(db.group.rows[0]!, { autoPinActive: true, lastPinnedMessageId: 42 });
    await tick(fromIst(2026, 12, 3, 9, 45), { skipScrape: true });
    seedIpo(db, makeIpo());
    await tick(fromIst(2026, 12, 3, 9, 50), { skipScrape: true });
    expect(fake.last('unpinChatMessage')!.payload.message_id).toBe(42);
    expect(fake.last('pinChatMessage')!.payload.message_id).toBe(db.group.rows[0]!.lastPinnedMessageId);
  });

  it('sends due DM reminders once, 3h before close', async () => {
    const { db, fake, tick } = setup(fromIst(2026, 12, 3, 13, 0));
    seedIpo(db, makeIpo());
    db.dmReminder.rows.push({ id: 1, userId: 777n, ipoId: 'deccan-rubber-3004', remindAt: fromIst(2026, 12, 3, 14), sentAt: null });
    await tick(fromIst(2026, 12, 3, 13, 30), { skipScrape: true });
    expect(fake.sent().filter((c) => c.payload.chat_id === 777)).toHaveLength(0);
    const res = await tick(fromIst(2026, 12, 3, 14, 5), { skipScrape: true });
    expect(res.reminders.sent).toBe(1);
    await tick(fromIst(2026, 12, 3, 14, 20), { skipScrape: true });
    const dms = fake.sent().filter((c) => c.payload.chat_id === 777);
    expect(dms).toHaveLength(1);
    expect(dms[0]!.payload.text).toContain('🚨 Closes in: 2h 55m');
  });
});

describe('handleCronRequest', () => {
  const run = vi.fn(async () => ({ planned: 0 }) as unknown as TickSummary);
  it('requires the bearer secret', async () => {
    const res = await handleCronRequest(new Request('https://x/api/cron/tick'), { secret: 's', runTick: run });
    expect(res.status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });
  it('runs the tick when authorized', async () => {
    const res = await handleCronRequest(
      new Request('https://x/api/cron/tick', { headers: { authorization: 'Bearer s' } }),
      { secret: 's', runTick: run },
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, planned: 0 });
  });
});
