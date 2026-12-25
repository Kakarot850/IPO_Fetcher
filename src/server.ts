import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Update } from 'grammy/types';
import { createBot } from './bot/bot';
import { syncBotCommands } from './bot/commands';
import { boolEnv, intEnv, loadDotEnv, optionalEnv, requireEnv } from './config';
import { getDb, type Db } from './db';
import { handleCronRequest } from './http/cron';
import { handleWebhookRequest } from './http/webhook';
import { runTick, type TickSummary } from './services/tick';

export type BotMode = 'polling' | 'webhook';

export interface ServerState {
  mode: BotMode;
  botRunning: boolean;
  cronIntervalMinutes: number;
  lastTickAt: string | null;
  lastTickOk: boolean | null;
}

export interface AppServerDeps {
  db: Pick<Db, 'ipo'>;
  mode: BotMode;
  cronSecret?: string;
  webhookSecret?: string;
  runTick: () => Promise<TickSummary>;
  handleUpdate?: (update: Update) => Promise<void>;
  getState?: () => Partial<ServerState>;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_UPDATES = ['message', 'callback_query', 'my_chat_member'] as const;

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('Request body too large');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? '127.0.0.1';
  const url = `http://${host}${req.url ?? '/'}`;
  const method = (req.method ?? 'GET').toUpperCase();
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else if (typeof v === 'string') {
      headers.set(k, v);
    }
  }
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await readBody(req) : undefined;
  return new Request(url, {
    method,
    headers,
    body: body && body.length > 0 ? new Uint8Array(body) : undefined,
  });
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  const body = Buffer.from(await response.arrayBuffer());
  res.end(body);
}

async function handleHealth(deps: AppServerDeps): Promise<Response> {
  const started = Date.now();
  const state = deps.getState?.() ?? {};
  const env = {
    botToken: !!process.env.BOT_TOKEN,
    webhookSecret: !!process.env.TELEGRAM_WEBHOOK_SECRET,
    cronSecret: !!process.env.CRON_SECRET,
    databaseUrl: !!process.env.DATABASE_URL,
  };
  const meta = {
    mode: state.mode ?? deps.mode,
    botRunning: state.botRunning ?? false,
    cronIntervalMinutes: state.cronIntervalMinutes ?? 0,
    lastTickAt: state.lastTickAt ?? null,
    lastTickOk: state.lastTickOk ?? null,
  };
  try {
    const lastSync = await deps.db.ipo.findFirst({ orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } });
    return Response.json({
      ok: true,
      db: 'up',
      ...meta,
      env,
      lastIpoSync: lastSync?.updatedAt ?? null,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    console.error('[health] database check failed', err);
    return Response.json({ ok: false, db: 'down', ...meta, env }, { status: 503 });
  }
}

/**
 * Creates the Node HTTP server used for VPS deployments.
 * Routes:
 *   GET  /health, /api/health         liveness + DB round-trip + scheduler status
 *   GET|POST /api/cron/tick           manual/external tick (Bearer CRON_SECRET)
 *   POST /api/webhook, /webhook       Telegram webhook (enabled only when mode === 'webhook')
 */
export function createAppServer(deps: AppServerDeps): Server {
  return createServer(async (req, res) => {
    try {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname.replace(/\/+$/, '') || '/';
      if (path === '/health' || path === '/api/health') {
        const response = await handleHealth(deps);
        await writeWebResponse(res, response);
        return;
      }
      if (path === '/api/cron/tick') {
        const webReq = await toWebRequest(req);
        const response = await handleCronRequest(webReq, {
          secret: deps.cronSecret,
          runTick: deps.runTick,
        });
        await writeWebResponse(res, response);
        return;
      }
      if (deps.mode === 'webhook' && (path === '/api/webhook' || path === '/webhook') && deps.handleUpdate) {
        const webReq = await toWebRequest(req);
        const response = await handleWebhookRequest(webReq, {
          secret: deps.webhookSecret,
          handleUpdate: deps.handleUpdate,
        });
        await writeWebResponse(res, response);
        return;
      }
      res.statusCode = 404;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('Not Found');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message === 'Request body too large') {
        res.statusCode = 413;
        res.end('Payload Too Large');
        return;
      }
      console.error('[server] request error', err);
      res.statusCode = 500;
      res.end('Internal Server Error');
    }
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startVpsServer(): Promise<void> {
  loadDotEnv();
  const token = requireEnv('BOT_TOKEN');
  requireEnv('DATABASE_URL');
  const cronSecret = requireEnv('CRON_SECRET');
  const rawMode = (optionalEnv('BOT_MODE') ?? 'polling').toLowerCase();
  const mode: BotMode = rawMode === 'webhook' ? 'webhook' : 'polling';
  const webhookSecret = mode === 'webhook' ? requireEnv('TELEGRAM_WEBHOOK_SECRET') : optionalEnv('TELEGRAM_WEBHOOK_SECRET');
  const port = intEnv('PORT', 3180);
  const host = optionalEnv('HOST') ?? '0.0.0.0';
  const cronIntervalMinutes = intEnv('CRON_INTERVAL_MINUTES', 15);
  const runTickOnStartup = boolEnv('RUN_TICK_ON_STARTUP', true);
  const autoSetWebhook = boolEnv('AUTO_SET_WEBHOOK', true);
  const publicUrl = optionalEnv('PUBLIC_URL')?.replace(/\/+$/, '');

  const db = getDb();
  await db.$queryRaw`SELECT 1`;
  console.log('[server] database connected');

  const bot = createBot(token, { db });
  await bot.init();
  await syncBotCommands(bot.api).catch((err) => console.warn('[server] command menu sync failed', err));
  console.log(`[server] bot initialized as @${bot.botInfo.username} (mode=${mode})`);

  const state: ServerState = {
    mode,
    botRunning: false,
    cronIntervalMinutes,
    lastTickAt: null,
    lastTickOk: null,
  };

  let inFlightTick: Promise<TickSummary> | null = null;
  const runScheduledTick = (): Promise<TickSummary> => {
    if (inFlightTick) {
      console.log('[tick] already running, joining current tick');
      return inFlightTick;
    }
    inFlightTick = runTick({
      db,
      api: bot.api,
      budgetMs: 90_000,
      scrape: {
        gmpUrl: optionalEnv('GMP_SOURCE_URL'),
        subscriptionUrl: optionalEnv('SUBSCRIPTION_SOURCE_URL'),
        detailLimit: intEnv('DETAIL_FETCH_LIMIT', 5),
      },
    })
      .then((summary) => {
        state.lastTickAt = new Date().toISOString();
        state.lastTickOk = summary.scrape.ok;
        console.log('[tick] completed', JSON.stringify(summary));
        return summary;
      })
      .catch((err) => {
        state.lastTickAt = new Date().toISOString();
        state.lastTickOk = false;
        console.error('[tick] failed', err);
        throw err;
      })
      .finally(() => {
        inFlightTick = null;
      });
    return inFlightTick;
  };

  const server = createAppServer({
    db,
    mode,
    cronSecret,
    webhookSecret,
    runTick: runScheduledTick,
    handleUpdate: async (update) => {
      await bot.handleUpdate(update);
    },
    getState: () => state,
  });

  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  console.log(`[server] listening on http://${host}:${port}`);

  let shuttingDown = false;
  if (mode === 'polling') {
    const startPollingLoop = async () => {
      while (!shuttingDown) {
        try {
          await bot.start({
            allowed_updates: [...ALLOWED_UPDATES],
            drop_pending_updates: false,
            onStart: () => {
              state.botRunning = true;
              console.log(`[server] polling active for @${bot.botInfo.username}`);
            },
          });
          if (!shuttingDown) {
            state.botRunning = false;
            console.warn('[server] polling stopped unexpectedly, restarting in 5s');
            await sleep(5_000);
          }
        } catch (err) {
          state.botRunning = false;
          if (shuttingDown) break;
          console.error('[server] polling error, retrying in 5s', err);
          await sleep(5_000);
        }
      }
    };
    void startPollingLoop();
  } else {
    state.botRunning = true;
    if (autoSetWebhook && publicUrl && /^https:\/\//.test(publicUrl)) {
      await bot.api
        .setWebhook(`${publicUrl}/api/webhook`, {
          secret_token: webhookSecret,
          allowed_updates: [...ALLOWED_UPDATES],
          max_connections: 10,
        })
        .then(() => console.log(`[server] webhook registered at ${publicUrl}/api/webhook`))
        .catch((err) => console.error('[server] auto webhook registration failed', err));
    }
  }

  let startupTimer: NodeJS.Timeout | undefined;
  let cronTimer: NodeJS.Timeout | undefined;
  if (cronIntervalMinutes > 0) {
    const intervalMs = cronIntervalMinutes * 60_000;
    cronTimer = setInterval(() => {
      void runScheduledTick().catch(() => undefined);
    }, intervalMs);
    console.log(`[server] scheduler enabled (every ${cronIntervalMinutes} min)`);
    if (runTickOnStartup) {
      startupTimer = setTimeout(() => {
        void runScheduledTick().catch(() => undefined);
      }, 2_000);
    }
  } else {
    console.log('[server] internal scheduler disabled (CRON_INTERVAL_MINUTES=0)');
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    state.botRunning = false;
    console.log(`[server] received ${signal}, shutting down...`);
    if (startupTimer) clearTimeout(startupTimer);
    if (cronTimer) clearInterval(cronTimer);
    if (mode === 'polling') {
      await bot.stop().catch((err) => console.warn('[server] bot.stop error', err));
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (inFlightTick) {
      await Promise.race([inFlightTick.catch(() => undefined), sleep(10_000)]);
    }
    await db.$disconnect().catch(() => undefined);
    console.log('[server] shutdown complete');
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  startVpsServer().catch((err) => {
    console.error('[server] fatal startup error', err);
    process.exit(1);
  });
}
