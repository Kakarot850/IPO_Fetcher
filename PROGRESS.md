# PROGRESS.md — Implementation Roadmap & Status

## Status Legend
- `[ ]` Not Started
- `[~]` In Progress
- `[x]` Completed

---

## Phase 1: Serverless Scaffolding & PostgreSQL Schema
- [x] Initialize TypeScript project (`package.json`, `tsconfig.json`, `vercel.json`, `.env.example`)
- [x] Configure Prisma with serverless PostgreSQL (`Group`, `Ipo`, `GmpHistory`, `AlertLog`, `DmReminder`)
- [x] Implement repository layer with unique-constraint idempotency for alerts and group settings CRUD
- [x] Write unit tests for repository logic and group threshold evaluation

> Notes: Plain Vercel `api/*.ts` functions (no Next.js) + Prisma 6 over a pooled Postgres URL (`DATABASE_URL`, `pgbouncer=true`) with `DIRECT_URL` for schema pushes. Alert idempotency = `claimAlert()` insert into `alert_logs` (unique index) before sending, `releaseAlert()` on transient failure. DM reminders claimed atomically via `updateMany(... sentAt: null)`. Verified: `npm run typecheck` clean, 32 tests passing.

## Phase 2: Mainboard IPO & GMP Data Ingestion
- [x] Build modular fetcher/parser for Mainboard IPO metadata (dates, price band, lot size, registrar)
- [x] Build GMP & live subscription scraper (QIB, NII, Retail) enforcing `issue_type === "MAINBOARD"`
- [x] Implement `GmpHistory` daily snapshot tracking to compute day-over-day GMP deltas
- [x] Write unit tests with mocked HTML/JSON payloads and fallback handling

> Notes: Source = InvestorGain server-rendered report tables (`src/scraper/investorgain.ts`): live GMP page (price, lot, size, dates, GMP, total sub), live subscription page (QIB/NII/RII, joined by numeric IPO id), and per-IPO page (registrar, allotment link, lower price band; fetched for at most `DETAIL_FETCH_LIMIT` IPOs per tick that still lack it). Mainboard = row carries the `IPO` badge and no `SME`/`Emerge` marker; unknown rows are dropped too. Cloudflare-obfuscated `L@<price>` listing tags are decoded. `syncIpos()` rejects non-`MAINBOARD` records, never erases known values with blanks, freezes GMP once listed, and upserts one `gmp_history` row per IPO per IST day; delta = today's GMP − latest earlier day's snapshot. Verified against fixtures (54 tests) and against live pages downloaded on 2026-12-03 (14 Mainboard kept, 11 SME dropped).

## Phase 3: Formatting Engine & Core Domain Logic
- [x] Implement IST live countdown formatter (`Xd Xh Xm` remaining until `17:00 IST` close)
- [x] Implement group threshold filter (`HIGHLIGHT` vs `STRICT` mode) and estimated lot profit calculator
- [x] Build Telegram HTML card templates (New IPO, Daily Digest, Urgency Ping, Allotment, Listing Day)
- [x] Write unit tests for HTML escaping, countdown edge cases, and threshold filtering

> Notes: IST is fixed UTC+05:30, so `src/services/time.ts` uses exact offset arithmetic (no tz database). Countdown rounds partial minutes up, switches ⏳→🚨 within 6h of close, shows `🔒 Closed` at/after the cut-off. Threshold: `minGainPct ≤ 0` = no filter; STRICT drops IPOs below the threshold or with unknown GMP; HIGHLIGHT badges qualifiers 🔥. Day-over-day change shows ₹ and percentage points of the upper band. Templates in `src/services/templates.ts`, all dynamic text escaped; messages truncated under 4096 chars on line boundaries. Verified: typecheck clean, 68 tests.

> Update (2026-12-03): message layout tightened after first group test. Company name is the headline (bold, upper-case; Telegram has no font sizes), GMP and closing date are bold, issue size and duplicate countdowns removed from cards, lists and digests (issue size kept only in the 📊 Details view). 122 tests passing.

## Phase 4: Webhook Bot & Group UX (`grammy`)
- [x] Configure `grammy` webhook handler (`POST /api/webhook`) with `X-Telegram-Bot-Api-Secret-Token` validation
- [x] Implement group auto-registration (`my_chat_member`) and admin-only permission middleware
- [x] Implement slash commands (`/start`, `/help`, `/open`, `/upcoming`, `/gmp`, `/closed`, `/setgain`, `/settings`)
- [x] Implement inline buttons (`📊 Details & Subscription`, `/settings` toggles, `🔔 Remind Me Before Close` with DM deep-link fallback)

> Notes: `api/webhook.ts` (Web `Request`→`Response` handler) → `src/http/webhook.ts`: constant-time secret check (401 otherwise), handles the update, always answers 200 within 8s and passes slower work to `waitUntil`. Bot in `src/bot/bot.ts`: `my_chat_member` registers/re-activates (welcome only on first join) or deactivates groups; supergroup migration carries settings over. `/setgain`, `/settings`, `/pin` and the settings buttons check `getChatMember` (creator/administrator; anonymous admins allowed). Lists send one message with a button row per IPO; details/back edit the message in place. Remind button stores the reminder, checks the user can be messaged with `sendChatAction`, and otherwise answers the callback with the `t.me/<bot>?start=remind_<id>` deep link. Verified with simulated updates through the real grammy bot (fake Bot API + in-memory DB): 89 tests, typecheck clean.

## Phase 5: Idempotent Cron Tick & Vercel Deployment Guide
- [x] Build `GET /api/cron/tick` with `CRON_SECRET` auth, IST time-window checks, and rate-limited broadcast dispatcher
- [x] Add `scripts/set-webhook.ts` and `GET /api/health` endpoint
- [x] Write `README.md` with step-by-step instructions for Neon/Supabase DB setup, Vercel deploy, webhook registration, and free `cron-job.org` 15-minute scheduler setup
- [x] Run full typecheck, unit tests, and simulated webhook/cron verification

> Notes: `api/cron/tick.ts` → `src/services/tick.ts`: scrape → sync → `refreshStatuses` (date-driven status advance) → `planAlerts` (pure; IST windows in `src/services/windows.ts`: digest 09:30–11:30 / 18:30–20:30, urgency 10:00–12:00 / 15:00–17:00 on close day, listing ≥10:05, event alerts 08:00–21:30) → `dispatchAlerts` (claim in `alert_logs`, chats in parallel ×4, sequential per chat, 429 retry_after honoured, 403/chat-not-found → `is_active=false`, transient failures release the claim) → DM reminders → pruning of rows older than 45 days. Allotment alert waits for the registrar link (at most 1 day). 45s time budget inside a 60s `maxDuration`; alerts not sent before the deadline go out on the next tick. `vercel.json` sets daily fallback crons at 04:00 and 13:00 UTC; the README documents the 15-minute cron-job.org trigger.
> Verification (2026-12-03): `npm run typecheck` clean; `npm test` 121/121 passing (scraper fixtures, sync, formatting, planner windows, bot via simulated updates, webhook auth, end-to-end ticks covering idempotency under 3 concurrent ticks, 429, kicked groups, scrape outage, auto-pin, DM reminders); `npm run simulate` replays a full IST day; parsers checked against live InvestorGain pages; `prisma validate` passes.
> Not verified here: no Postgres or Telegram is available locally, so real Prisma queries, the Bot API and Vercel's runtime were exercised only through fakes. First deploy: check `/api/health`, `set-webhook --info` and one manual tick.

## Phase 6: Bug Fixes (`/set` GMP, Live Scraper) & VPS Deployment Readiness
- [x] Fix InvestorGain RSC `reportTableData` parsing, `/ipo/` detail URL redirects, `gmpData` extraction, `findTable` header validation, and comma listing prices (`L@1,250.00`)
- [x] Fix supergroup `migrateGroup` overwriting settings with defaults, migrate `alertLog` rows, re-activate groups in `getOrCreateGroup`, and fix `400: not enough rights` deactivation bug
- [x] Add `/set` & `/setgmp` aliases, case-insensitive command normalization, flexible `parseGainCommand`, interactive preset buttons on bare `/set`/`/setgain`, mode toggle button, and `STRICT` filtering across `/open`, `/upcoming`, `/gmp`, `/closed`
- [x] Add VPS server (`src/server.ts`), CLI tick runner (`scripts/run-tick.ts`), `tsconfig.build.json`, `Dockerfile`, `docker-compose.yml`, `ecosystem.config.cjs`, `deploy/ipo-tele.service`, and VPS deployment docs
- [x] Expand unit/integration tests and verify typecheck, tests, VPS build, Prisma schema, and live read-only scrape

## Phase 7: GitHub Actions CI/CD Pipeline for VPS
- [x] Add `.github/workflows/ci-cd.yml` (`ci` job: Prisma validate, typecheck, Vitest, VPS bundle check, Docker build; `deploy` job: serialized SSH deploy to VPS on `main` pushes & manual dispatch, graceful skip before secrets are added)
- [x] Add `scripts/vps-deploy.sh` supporting auto-detected `docker`, `pm2`, and `systemd` runtimes with post-deploy `/api/health` polling and automatic failure log dump
- [x] Document CI/CD architecture, one-time VPS bootstrap, SSH deploy key generation, and GitHub Actions secrets in `README.md`
