import type { TickSummary } from '../services/tick';
import { isBearerAuthorized } from './auth';

export interface CronDeps {
  secret: string | undefined;
  runTick: () => Promise<TickSummary>;
}

/** GET /api/cron/tick — requires `Authorization: Bearer <CRON_SECRET>`. */
export async function handleCronRequest(request: Request, deps: CronDeps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }
  if (!isBearerAuthorized(request.headers.get('authorization'), deps.secret)) {
    return new Response('Unauthorized', { status: 401 });
  }
  try {
    const summary = await deps.runTick();
    return Response.json({ ok: true, ...summary });
  } catch (err) {
    console.error('[cron] tick failed', err);
    return Response.json({ ok: false, error: String(err) }, { status: 500 });
  }
}
