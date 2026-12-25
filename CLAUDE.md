# CLAUDE.md — Engineering Rules & Vercel Serverless Conventions

## Project Overview
Mainboard IPO Tracker Telegram Bot for Indian equity markets. Supports **dual deployment**:
- **Vercel Free (Hobby) Tier** serverless execution (`api/*.ts`) using webhooks, external cloud PostgreSQL, and idempotent cron ticks.
- **VPS / Docker** long-running Node.js server (`src/server.ts`) supporting `BOT_MODE=polling` (default) or `webhook`, built-in periodic cron scheduler with single-flight locking, and graceful shutdown.

## Strict Serverless & Domain Rules
1. **Stateless Execution Only:** Never rely on in-memory caches, background `setInterval` loops, or local SQLite files. Every invocation must persist state to external PostgreSQL and exit cleanly.
2. **Webhook Security:** `/api/webhook` MUST validate `X-Telegram-Bot-Api-Secret-Token` against `process.env.TELEGRAM_WEBHOOK_SECRET` and return HTTP `200` promptly so Telegram never retries duplicate updates.
3. **Cron Security & Windowed Idempotency:**
   - `/api/cron/tick` MUST verify `Authorization: Bearer ${process.env.CRON_SECRET}`.
   - Use time-window matching in `Asia/Kolkata` (IST) combined with a unique DB constraint on `alert_logs (chat_id, ipo_id, alert_type, date_bucket)` so overlapping or retried ticks never send duplicate messages.
   - Keep `/api/cron/tick` execution fast (parallelize scraper fetches and batch Telegram sends with controlled concurrency) to finish well within Vercel's function timeout.
4. **Mainboard Only:** Never ingest, store, or broadcast SME IPOs. Explicitly validate `issue_type === "MAINBOARD"` before saving to DB.
5. **Timezone Discipline:** Store all timestamps in UTC in PostgreSQL and convert to `Asia/Kolkata` (IST) for all schedules, countdowns, and UPI mandate cutoffs (`17:00 IST`).
6. **Telegram Formatting & Error Resilience:**
   - Escape all dynamic company names and text for Telegram `HTML` parse mode to avoid `can't parse entities` errors.
   - Handle `429 Too Many Requests` (`retry_after`) gracefully and mark groups `is_active = false` on `403 Forbidden: bot was kicked`.

## Architecture & Code Structure
- `api/webhook.ts` (or `src/app/api/webhook/route.ts`) — Telegram webhook entrypoint.
- `api/cron/tick.ts` (or `src/app/api/cron/tick/route.ts`) — Scheduled scraper + alert dispatcher entrypoint.
- `api/health.ts` — Lightweight healthcheck endpoint.
- `vercel.json` — Vercel function configuration and daily fallback cron definition.
- `prisma/schema.prisma` — PostgreSQL schema (`Group`, `Ipo`, `GmpHistory`, `AlertLog`, `DmReminder`).
- `src/scraper/` — Modular Mainboard IPO & GMP fetchers with retry logic and Mainboard filter.
- `src/services/` — Countdown formatter, gain threshold filter, HTML message templates, and rate-limited dispatcher.
- `src/bot/` — `grammy` bot instance, slash commands, admin guard, and inline callback handlers.
- `scripts/set-webhook.ts` — CLI helper to register the deployed Vercel webhook URL with Telegram.
- `tests/` — Unit tests for countdown logic, gain threshold filtering, HTML escaping, and windowed cron matching.

## Development Workflow
- Check `PROGRESS.md` at the start of every task and update checkboxes + notes upon completing each milestone.
- Run `npm test` and `npm run typecheck` before marking any phase complete.
- Document all required environment variables in `.env.example` (`BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `CRON_SECRET`, `DATABASE_URL`).
