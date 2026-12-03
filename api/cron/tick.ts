import { Api } from 'grammy';
import { intEnv, optionalEnv, requireEnv } from '../../src/config';
import { getDb } from '../../src/db';
import { handleCronRequest } from '../../src/http/cron';
import { runTick } from '../../src/services/tick';

function tick() {
  return runTick({
    db: getDb(),
    api: new Api(requireEnv('BOT_TOKEN')),
    budgetMs: 45_000, // vercel.json maxDuration is 60s
    scrape: {
      gmpUrl: optionalEnv('GMP_SOURCE_URL'),
      subscriptionUrl: optionalEnv('SUBSCRIPTION_SOURCE_URL'),
      detailLimit: intEnv('DETAIL_FETCH_LIMIT', 3),
    },
  });
}

/** Vercel Cron and cron-job.org call this with `Authorization: Bearer <CRON_SECRET>`. */
export function GET(request: Request): Promise<Response> {
  return handleCronRequest(request, { secret: process.env.CRON_SECRET, runTick: tick });
}

export function POST(request: Request): Promise<Response> {
  return handleCronRequest(request, { secret: process.env.CRON_SECRET, runTick: tick });
}
