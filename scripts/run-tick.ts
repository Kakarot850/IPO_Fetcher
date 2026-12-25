/**
 * Runs a single cron tick from the CLI (useful for VPS verification or system crontab).
 *
 *   npm run tick
 */
import { Api } from 'grammy';
import { intEnv, loadDotEnv, optionalEnv, requireEnv } from '../src/config';
import { getDb } from '../src/db';
import { runTick } from '../src/services/tick';

async function main() {
  loadDotEnv();
  const db = getDb();
  try {
    const summary = await runTick({
      db,
      api: new Api(requireEnv('BOT_TOKEN')),
      budgetMs: 90_000,
      scrape: {
        gmpUrl: optionalEnv('GMP_SOURCE_URL'),
        subscriptionUrl: optionalEnv('SUBSCRIPTION_SOURCE_URL'),
        detailLimit: intEnv('DETAIL_FETCH_LIMIT', 5),
      },
    });
    console.log(JSON.stringify({ ok: true, ...summary }, null, 2));
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
