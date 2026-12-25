import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDotEnv } from '../src/config';
import { createAppServer } from '../src/server';
import type { TickSummary } from '../src/services/tick';

const fakeTick = async (): Promise<TickSummary> => ({
  now: '2026-12-25T10:00:00.000Z',
  scrape: { ok: true, mainboard: 5, skippedSme: 2, created: 1, warnings: [] },
  statusChanges: 0,
  planned: 0,
  dispatch: { sent: 0, alreadyClaimed: 0, failed: 0, deferred: 0, deactivated: 0 },
  reminders: { sent: 0, failed: 0 },
  durationMs: 12,
});

function fakeDb() {
  return {
    ipo: {
      findFirst: vi.fn(async () => ({ updatedAt: new Date('2026-12-25T09:55:00.000Z') })),
    },
  };
}

describe('createAppServer', () => {
  const servers: Array<ReturnType<typeof createAppServer>> = [];

  afterEach(async () => {
    while (servers.length) {
      const s = servers.pop()!;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  async function listen(server: ReturnType<typeof createAppServer>) {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  it('serves /health and /api/health, guards /api/cron/tick, and disables /api/webhook in polling mode', async () => {
    const runTick = vi.fn(fakeTick);
    const base = await listen(
      createAppServer({
        db: fakeDb() as never,
        mode: 'polling',
        cronSecret: 'cron-secret',
        runTick,
        getState: () => ({ mode: 'polling', botRunning: true, cronIntervalMinutes: 15 }),
      }),
    );

    const health = await fetch(`${base}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, db: 'up', mode: 'polling', botRunning: true });

    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/api/cron/tick`)).status).toBe(401);
    const tickRes = await fetch(`${base}/api/cron/tick`, { headers: { authorization: 'Bearer cron-secret' } });
    expect(tickRes.status).toBe(200);
    expect(await tickRes.json()).toMatchObject({ ok: true, scrape: { ok: true, mainboard: 5 } });
    expect(runTick).toHaveBeenCalledTimes(1);

    const wh = await fetch(`${base}/api/webhook`, { method: 'POST', body: JSON.stringify({ update_id: 1 }) });
    expect(wh.status).toBe(404);
  });

  it('serves /api/webhook in webhook mode and validates secret header', async () => {
    const handleUpdate = vi.fn(async () => undefined);
    const base = await listen(
      createAppServer({
        db: fakeDb() as never,
        mode: 'webhook',
        cronSecret: 'cron-secret',
        webhookSecret: 'wh-secret',
        runTick: fakeTick,
        handleUpdate,
      }),
    );

    const bad = await fetch(`${base}/api/webhook`, { method: 'POST', body: JSON.stringify({ update_id: 1 }) });
    expect(bad.status).toBe(401);
    expect(handleUpdate).not.toHaveBeenCalled();

    const ok = await fetch(`${base}/api/webhook`, {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': 'wh-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ update_id: 42 }),
    });
    expect(ok.status).toBe(200);
    expect(handleUpdate).toHaveBeenCalledWith({ update_id: 42 });
  });
});

describe('loadDotEnv', () => {
  it('loads values, handles export/comments/quotes, and defaults DIRECT_URL to DATABASE_URL', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ipo-env-'));
    const envFile = join(dir, '.env');
    const savedDb = process.env.DATABASE_URL;
    const savedDirect = process.env.DIRECT_URL;
    const savedFoo = process.env.TEST_IPO_FOO;
    try {
      delete process.env.DATABASE_URL;
      delete process.env.DIRECT_URL;
      delete process.env.TEST_IPO_FOO;
      writeFileSync(
        envFile,
        '# comment\nexport TEST_IPO_FOO="bar"\nDATABASE_URL=postgresql://u:p@localhost:5432/db\n',
        'utf8',
      );
      loadDotEnv(envFile);
      expect(process.env.TEST_IPO_FOO).toBe('bar');
      expect(process.env.DIRECT_URL).toBe('postgresql://u:p@localhost:5432/db');
    } finally {
      if (savedDb === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = savedDb;
      if (savedDirect === undefined) delete process.env.DIRECT_URL;
      else process.env.DIRECT_URL = savedDirect;
      if (savedFoo === undefined) delete process.env.TEST_IPO_FOO;
      else process.env.TEST_IPO_FOO = savedFoo;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
