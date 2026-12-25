import { describe, expect, it, vi } from 'vitest';
import { claimAlert, releaseAlert, type AlertKey } from '../src/repo/alerts';
import { claimReminder, createReminder, REMINDER_LEAD_MS } from '../src/repo/reminders';
import { getOrCreateGroup, migrateGroup, registerGroup } from '../src/repo/groups';
import { createFakeDb } from './helpers/fake-db';

/** Minimal in-memory stand-in for the alert_logs unique index. */
function fakeAlertDb() {
  const rows = new Set<string>();
  const k = (d: AlertKey) => `${d.chatId}|${d.ipoId}|${d.alertType}|${d.dateBucket}`;
  return {
    rows,
    alertLog: {
      create: vi.fn(async ({ data }: { data: AlertKey }) => {
        if (rows.has(k(data))) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        rows.add(k(data));
        return data;
      }),
      delete: vi.fn(async ({ where }: { where: { chatId_ipoId_alertType_dateBucket: AlertKey } }) => {
        const key = k(where.chatId_ipoId_alertType_dateBucket);
        if (!rows.delete(key)) throw Object.assign(new Error('Not found'), { code: 'P2025' });
      }),
    },
  };
}

const key: AlertKey = { chatId: -100123n, ipoId: 'acme-1', alertType: 'DIGEST', dateBucket: '2026-12-03@0930' };

describe('claimAlert (unique-constraint idempotency)', () => {
  it('lets exactly one of several overlapping ticks claim the same alert', async () => {
    const db = fakeAlertDb();
    const results = await Promise.all([1, 2, 3].map(() => claimAlert(db as never, key)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('treats different date buckets as different alerts', async () => {
    const db = fakeAlertDb();
    expect(await claimAlert(db as never, key)).toBe(true);
    expect(await claimAlert(db as never, { ...key, dateBucket: '2026-12-03@1830' })).toBe(true);
  });

  it('allows a retry after the claim is released, and release is idempotent', async () => {
    const db = fakeAlertDb();
    expect(await claimAlert(db as never, key)).toBe(true);
    await releaseAlert(db as never, key);
    await releaseAlert(db as never, key); // no throw on missing row
    expect(await claimAlert(db as never, key)).toBe(true);
  });

  it('rethrows non-unique database errors', async () => {
    const db = { alertLog: { create: vi.fn().mockRejectedValue(new Error('connection reset')) } };
    await expect(claimAlert(db as never, key)).rejects.toThrow('connection reset');
  });
});

describe('createReminder', () => {
  const now = new Date('2026-12-03T04:00:00Z');
  const close = new Date('2026-12-04T11:30:00Z'); // 17:00 IST

  it('schedules 3 hours before close', async () => {
    const create = vi.fn().mockResolvedValue({});
    expect(await createReminder({ dmReminder: { create } } as never, 1n, 'x', close, now)).toBe('created');
    expect(create.mock.calls[0]![0].data.remindAt.getTime()).toBe(close.getTime() - REMINDER_LEAD_MS);
  });

  it('schedules immediately when already inside the 3h window', async () => {
    const create = vi.fn().mockResolvedValue({});
    const lateNow = new Date(close.getTime() - 60 * 60_000);
    await createReminder({ dmReminder: { create } } as never, 1n, 'x', close, lateNow);
    expect(create.mock.calls[0]![0].data.remindAt.getTime()).toBe(lateNow.getTime());
  });

  it('reports duplicates and closed issues', async () => {
    const dup = vi.fn().mockRejectedValue({ code: 'P2002' });
    expect(await createReminder({ dmReminder: { create: dup } } as never, 1n, 'x', close, now)).toBe('exists');
    expect(await createReminder({ dmReminder: { create: dup } } as never, 1n, 'x', now, close)).toBe('too_late');
  });
});

describe('claimReminder', () => {
  it('claims only when sent_at was still NULL', async () => {
    let sent = false;
    const updateMany = vi.fn(async () => {
      if (sent) return { count: 0 };
      sent = true;
      return { count: 1 };
    });
    const db = { dmReminder: { updateMany } } as never;
    expect(await claimReminder(db, 1, new Date())).toBe(true);
    expect(await claimReminder(db, 1, new Date())).toBe(false);
  });
});

describe('registerGroup', () => {
  it('re-activates without resetting existing settings', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    await registerGroup({ group: { upsert } } as never, -1n, 'Traders');
    const arg = upsert.mock.calls[0]![0];
    expect(arg.update).toEqual({ title: 'Traders', isActive: true });
    expect(arg.update).not.toHaveProperty('minGainPct');
  });
});

describe('getOrCreateGroup & migrateGroup', () => {
  it('re-activates a previously deactivated group on command', async () => {
    const db = createFakeDb();
    await db.group.create({ data: { chatId: -100n, title: 'Old', isActive: false, minGainPct: 15 } });
    const g = await getOrCreateGroup(db as never, -100n, 'New Title');
    expect(g.isActive).toBe(true);
    expect(g.minGainPct).toBe(15);
    expect(g.title).toBe('New Title');
  });

  it('preserves settings and copies alert logs even when new supergroup row already exists with defaults', async () => {
    const db = createFakeDb();
    await db.group.create({
      data: {
        chatId: -5465n,
        title: 'IPO_Reminder',
        minGainPct: 20,
        filterMode: 'STRICT',
        dailyDigestEnabled: false,
        autoPinActive: true,
        isActive: true,
      },
    });
    // Simulate Telegram sending my_chat_member on the new supergroup ID before migrate_to_chat_id.
    await registerGroup(db as never, -1006046n, 'IPO_Reminder');
    await db.alertLog.create({
      data: { chatId: -5465n, ipoId: 'abc-1', alertType: 'IPO_OPEN', dateBucket: 'once', messageId: 10 },
    });

    await migrateGroup(db as never, -5465n, -1006046n);

    const oldRow = await db.group.findUnique({ where: { chatId: -5465n } });
    const newRow = await db.group.findUnique({ where: { chatId: -1006046n } });
    expect(oldRow!.isActive).toBe(false);
    expect(newRow).toMatchObject({
      isActive: true,
      minGainPct: 20,
      filterMode: 'STRICT',
      dailyDigestEnabled: false,
      autoPinActive: true,
    });
    const migratedAlert = await db.alertLog.findUnique({
      where: {
        chatId_ipoId_alertType_dateBucket: {
          chatId: -1006046n,
          ipoId: 'abc-1',
          alertType: 'IPO_OPEN',
          dateBucket: 'once',
        },
      },
    });
    expect(migratedAlert).not.toBeNull();
  });
});
