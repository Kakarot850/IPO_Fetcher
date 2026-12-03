import { getDb } from '../src/db';

/**
 * GET /api/health — liveness plus a cheap DB round-trip.
 * Returns 200 when the database answers, 503 otherwise. No secrets are exposed.
 */
export async function GET(): Promise<Response> {
  const started = Date.now();
  const env = {
    botToken: !!process.env.BOT_TOKEN,
    webhookSecret: !!process.env.TELEGRAM_WEBHOOK_SECRET,
    cronSecret: !!process.env.CRON_SECRET,
    databaseUrl: !!process.env.DATABASE_URL,
  };
  try {
    const lastSync = await getDb().ipo.findFirst({ orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } });
    return Response.json({
      ok: true,
      db: 'up',
      env,
      lastIpoSync: lastSync?.updatedAt ?? null,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[health] database check failed', err);
    return Response.json({ ok: false, db: 'down', env }, { status: 503 });
  }
}
