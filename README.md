# Mainboard IPO Tracker — Telegram Bot (Vercel Hobby tier)

A Telegram bot for groups that tracks **Indian Mainboard IPOs only** (SME issues are filtered out): grey-market premium (GMP), day-over-day GMP change, live subscription (QIB / NII / Retail), closing countdowns, allotment links and listing-day results. It runs on the free Vercel Hobby tier using webhooks, a free Postgres database (Neon or Supabase), and an idempotent cron endpoint.

> GMP is unofficial grey-market data. The bot reports it; it is not investment advice.

## What it posts

| When (IST) | Message | Rule |
|---|---|---|
| Any tick, 08:00–21:30 | 🆕 New Mainboard IPO announced | once per IPO per group, for IPOs first seen after the group joined |
| Any tick, 08:00–21:30 | 🟢 IPO now open | once per IPO per group |
| 09:30–11:30 and 18:30–20:30 | 🌅/🌆 GMP & trend digest | once per window per group (if digests are on); optional auto-pin |
| 10:00–12:00 and 15:00–17:00 on close day | 🚨 Closing today + 5 PM UPI-mandate reminder | once per window |
| Once allotment is out (registrar link known, or 1 day after) | 📬 Allotment link | once per IPO |
| From 10:05 on listing day | 🔔 Listing price and gain vs final GMP | once per IPO |
| 3 h before close | ⏰ Private DM reminder | for users who tapped **🔔 Remind Me Before Close** |

Per-group settings (admins only): `/set <pct>` (alias of `/setgain <pct>`, e.g. `/set 20`, `/set 20 strict`, `/set off`, or bare `/set` for interactive preset buttons), `/settings` (HIGHLIGHT vs STRICT mode, digests on/off, auto-pin) and `/pin on|off`.
- **HIGHLIGHT**: everything is posted; IPOs with GMP ≥ threshold get 🔥.
- **STRICT**: IPOs below the threshold (or with unknown GMP) are hidden from alerts, digests, and group list commands (`/open`, `/upcoming`, `/gmp`, `/closed`).

Commands for everyone: `/open`, `/upcoming`, `/gmp`, `/closed`, `/help`, `/start`.

## How it works

```
Telegram ──POST /api/webhook──▶ grammy bot ──▶ Postgres (groups, reminders)
cron-job.org / Vercel Cron ──GET /api/cron/tick──▶ scrape ▶ sync ▶ plan ▶ claim ▶ send
```

- **Webhook** (`api/webhook.ts`): checks `X-Telegram-Bot-Api-Secret-Token` (401 otherwise), handles the update and always answers 200 within 8 s, so Telegram never re-delivers it.
- **Cron tick** (`api/cron/tick.ts`): requires `Authorization: Bearer <CRON_SECRET>`. Each tick:
  1. fetches the InvestorGain live GMP and live subscription pages in parallel (plus up to `DETAIL_FETCH_LIMIT` per-IPO pages for registrar and price band), keeps rows tagged Mainboard, and upserts them, with one GMP snapshot per IPO per IST day;
  2. works out which alerts are due in the current IST window;
  3. for each alert, inserts a row into `alert_logs` first. A unique index on `(chat_id, ipo_id, alert_type, date_bucket)` means overlapping or retried ticks cannot send twice. A transient send failure deletes the row so the next tick retries;
  4. sends DM reminders that are due.
  If the source site is down, alerts still go out from the last stored data.
- **Telegram errors**: waits out `429 retry_after` (up to 10 s, inside the time budget), marks a group `is_active = false` on 403 (kicked) or "chat not found", and moves settings to the new chat id when a group is upgraded to a supergroup.

## Project layout

```
api/webhook.ts          Telegram webhook (POST)
api/cron/tick.ts        Scheduled scrape + alert dispatcher (GET, Bearer auth)
api/health.ts           Health check with DB round-trip
prisma/schema.prisma    Group, Ipo, GmpHistory, AlertLog, DmReminder
src/scraper/            InvestorGain parsers, HTTP retry, Mainboard filter, registrar links
src/services/           IST time, countdown, threshold, templates, sync, planner, dispatcher, tick
src/bot/                grammy bot, admin guard, keyboards
src/repo/               Prisma repositories (idempotent claims)
scripts/set-webhook.ts  Registers the webhook and command menu
scripts/simulate.ts     Offline simulation of a full day (no DB or Telegram needed)
tests/                  Vitest unit and end-to-end tests with fixtures
```

---

## VPS deployment (recommended)

The VPS server (`src/server.ts`) runs the bot 24/7 with an internal 15-minute cron scheduler and health/tick HTTP endpoints. By default it uses `BOT_MODE=polling`, which requires **no domain or SSL certificate** and automatically clears any old paused Vercel webhook so group commands immediately arrive at your VPS.

### Option A — Docker Compose (fastest)
Includes PostgreSQL 16 + automatic `prisma db push` on startup.

```bash
git clone <your-repo-url> ipo_tele && cd ipo_tele
cp .env.example .env
# Fill in BOT_TOKEN, CRON_SECRET, TELEGRAM_WEBHOOK_SECRET.
# Leave DATABASE_URL / DIRECT_URL commented out to use the bundled Postgres container,
# OR keep your existing Neon/Supabase URLs to preserve historical data.
docker compose up -d --build
docker compose logs -f bot
curl http://127.0.0.1:3180/api/health
```

### Option B — Ubuntu/Debian VPS (Node.js 20+ with PM2 or systemd)
```bash
git clone <your-repo-url> ipo_tele && cd ipo_tele
cp .env.example .env          # set BOT_TOKEN, CRON_SECRET, DATABASE_URL (DIRECT_URL optional)
npm ci
npm run build:vps
npx prisma db push
npm run tick                  # optional: verify live scrape + DB write once
```

**With PM2:**
```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

**With systemd:**
```bash
sudo cp deploy/ipo-tele.service /etc/systemd/system/ipo-tele.service
# Edit WorkingDirectory / EnvironmentFile / ExecStart if your path differs from /opt/ipo_tele
sudo systemctl daemon-reload
sudo systemctl enable --now ipo-tele
sudo journalctl -u ipo-tele -f
```

**Switching to webhook mode on VPS (optional):** set `BOT_MODE=webhook`, `PUBLIC_URL=https://ipo.yourdomain.com`, and `TELEGRAM_WEBHOOK_SECRET=<secret>`, and reverse-proxy HTTPS traffic to `http://127.0.0.1:3180`.

---

## CI/CD Pipeline (GitHub Actions → VPS)

`.github/workflows/ci-cd.yml` runs a two-stage pipeline on GitHub Actions:

```
Push / PR to main ──▶ [1. CI: Prisma validate → tsc → Vitest → VPS build → Docker build]
                            │
                            ▼ (only on push to main / manual dispatch, after CI passes)
                      [2. CD: SSH into VPS → git reset to exact SHA → rebuild/restart → /api/health gate]
```

- **App secrets stay on the VPS:** `BOT_TOKEN`, `DATABASE_URL`, and `CRON_SECRET` live only in `/opt/ipo_tele/.env` on your VPS — GitHub only holds an SSH deploy key.
- **Safe before VPS setup:** Until you add the GitHub SSH secrets, the `deploy` job automatically skips cleanly with a notice so CI stays green.
- **Concurrency & healthcheck gate:** Simultaneous pushes queue safely (`cancel-in-progress: false`), and every deploy polls `http://127.0.0.1:3180/api/health` for `"ok":true` (dumping container/PM2/systemd logs and failing the workflow if unhealthy).

### One-time CI/CD setup (3 minutes)

1. **Bootstrap the folder once on your VPS** (example using `/opt/ipo_tele`):
   ```bash
   sudo mkdir -p /opt/ipo_tele && sudo chown "$USER:$USER" /opt/ipo_tele
   git clone https://github.com/Kakarot850/IPO_Fetcher.git /opt/ipo_tele
   cd /opt/ipo_tele
   cp .env.example .env
   nano .env                     # set BOT_TOKEN, CRON_SECRET (and DATABASE_URL if not using bundled Docker Postgres)
   docker compose up -d --build  # (or start once with PM2 / systemd)
   ```

2. **Create a dedicated SSH deploy key for GitHub Actions** (run on your VPS):
   ```bash
   ssh-keygen -t ed25519 -C "github-actions-ipo-tele" -f ~/.ssh/ipo_tele_deploy -N ""
   cat ~/.ssh/ipo_tele_deploy.pub >> ~/.ssh/authorized_keys
   chmod 600 ~/.ssh/authorized_keys
   cat ~/.ssh/ipo_tele_deploy    # copy this private key for GitHub Secrets below, then rm ~/.ssh/ipo_tele_deploy
   ```

3. **Add Repository Secrets on GitHub** (**Settings → Secrets and variables → Actions → New repository secret**):

   | Secret | Required | Value |
   |---|---|---|
   | `VPS_HOST` | ✅ | Your VPS public IP or hostname (e.g. `203.0.113.10`) |
   | `VPS_USER` | ✅ | SSH username on the VPS (e.g. `ubuntu` or `root`; must be in the `docker` group if using Docker) |
   | `VPS_SSH_KEY` | ✅ | Full contents of `~/.ssh/ipo_tele_deploy` private key |
   | `VPS_PORT` | – | SSH port if not `22` |
   | `VPS_APP_DIR` | – | Path on VPS if not `/opt/ipo_tele` |
   | `VPS_DEPLOY_MODE` | – | `auto` (default — detects Docker Compose, PM2, or systemd), `docker`, `pm2`, or `systemd` |
   | `VPS_KNOWN_HOSTS` | – | Optional pinned `ssh-keyscan` line for strict host key verification |

   *(Note: if deploying via `systemd` as a non-root user, allow passwordless restart with `echo "$USER ALL=(ALL) NOPASSWD: /bin/systemctl restart ipo-tele" | sudo tee /etc/sudoers.d/ipo-tele`.)*

4. Trigger **Actions → CI/CD → Run workflow** (or push any commit to `main`) to watch it test, deploy, and verify `/api/health`.

---

## Vercel deployment checklist (alternative)

### 0. Prerequisites
- Node.js 20+ and npm, a GitHub (or GitLab/Bitbucket) account, and a free Vercel account.
- Create the bot: message **@BotFather** → `/newbot` → copy the **bot token**.
- Optional but recommended: in @BotFather → `/setjoingroups` → *Enable*. Privacy mode can stay **on**; the bot only needs commands and its own buttons.

### 1. Create a free Postgres database

**Option A — Neon** (https://neon.tech)
1. Create a project (choose a region close to Mumbai, e.g. `aws-ap-southeast-1` Singapore).
2. In **Connection Details** copy two strings:
   - **Pooled** (host contains `-pooler`) → `DATABASE_URL`. Append `&pgbouncer=true&connection_limit=1`.
     `postgresql://USER:PASS@ep-xxx-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&pgbouncer=true&connection_limit=1`
   - **Direct** (same host without `-pooler`) → `DIRECT_URL`.
     `postgresql://USER:PASS@ep-xxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`

**Option B — Supabase** (https://supabase.com)
1. Create a project (region `ap-south-1` Mumbai).
2. **Project Settings → Database → Connection string**:
   - **Transaction pooler** (port `6543`) → `DATABASE_URL`, append `?pgbouncer=true&connection_limit=1`.
   - **Direct connection** / session pooler (port `5432`) → `DIRECT_URL`.

### 2. Create the tables
```bash
npm install
cp .env.example .env          # fill in DATABASE_URL and DIRECT_URL
npx prisma db push            # creates the 5 tables and the unique indexes
```

### 3. Generate secrets
Two random strings (letters, digits, `_` and `-` only, because Telegram restricts the webhook secret):
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # TELEGRAM_WEBHOOK_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # CRON_SECRET
```

### 4. Deploy to Vercel (Hobby / free)
1. Push this folder to a Git repository and **Import Project** in Vercel (Framework preset: **Other**; Vercel picks up `vercel.json`).
2. **Settings → Environment Variables** (Production), then redeploy:

   | Name | Value |
   |---|---|
   | `BOT_TOKEN` | token from @BotFather |
   | `TELEGRAM_WEBHOOK_SECRET` | secret #1 |
   | `CRON_SECRET` | secret #2 (Vercel Cron sends it as `Authorization: Bearer …` automatically) |
   | `DATABASE_URL` | pooled URL from step 1 |
   | `DIRECT_URL` | direct URL from step 1 |
   | `BOT_USERNAME` | *(optional)* bot username without `@`, used for deep links |

3. Check `https://<your-app>.vercel.app/api/health`. It should return `{"ok":true,"db":"up",…}`.

   Alternatively, with the Vercel CLI: `npm i -g vercel && vercel link && vercel env add BOT_TOKEN … && vercel --prod`.

### 5. Register the webhook
```bash
# with BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in .env (same values as on Vercel)
npm run set-webhook -- https://<your-app>.vercel.app
npm run set-webhook -- --info     # verify: url set, no last_error_message
```
This also publishes the command menu (`/open`, `/upcoming`, `/gmp`, `/closed`, `/setgain`, `/settings`, `/help`).

### 6. Schedule the cron tick every 15 minutes (cron-job.org, free)
Vercel Hobby crons run **once a day** and may fire up to an hour late. `vercel.json` defines two daily fallbacks (04:00 UTC = 09:30 IST, 13:00 UTC = 18:30 IST) so the digests still go out even without an external trigger. For the 10:00 and 15:00 closing pings, timely new-IPO alerts and the 3-hour DM reminders, add an external trigger:

1. Sign up at https://cron-job.org → **Create cronjob**.
2. **URL**: `https://<your-app>.vercel.app/api/cron/tick`
3. **Schedule**: every 15 minutes (`*/15 * * * *`). Time zone does not matter; the bot computes IST itself.
4. **Advanced → Headers**: add `Authorization` = `Bearer <CRON_SECRET>`.
5. **Request method**: GET. Set the request timeout to 30 s or more.
6. Save, then **Test run**. The response is a JSON summary, e.g.
   `{"ok":true,"scrape":{"ok":true,"mainboard":14,"skippedSme":11,…},"planned":3,"dispatch":{"sent":3,…}}`

A 15-minute schedule uses about 2,900 function invocations a month, well within Hobby limits. Overlapping, retried or extra ticks are harmless because every send is claimed in `alert_logs` first.

### 7. Add the bot to your group
Add the bot to a group. It registers the group and posts a welcome card. To use auto-pin, make the bot an admin with the **Pin messages** right. An admin can then run `/setgain 15` and `/settings`.

---

## Local development

```bash
npm install
npm test            # 120+ unit and end-to-end tests (no DB or network needed)
npm run typecheck
npm run simulate    # replays a trading day: webhook updates + cron ticks against fixtures
```

Trigger a tick manually against a deployment:
```bash
curl -H "Authorization: Bearer $CRON_SECRET" https://<your-app>.vercel.app/api/cron/tick
```

## Data source notes
- Data is read from InvestorGain's public, server-rendered report pages (`GMP_SOURCE_URL`, `SUBSCRIPTION_SOURCE_URL`). Each row's issue-type badge decides Mainboard (`IPO`) vs SME (`NSE SME` / `BSE SME`). Rows without a clear Mainboard badge are dropped.
- If the site changes its layout, the parser throws `GMP table not found`. The tick still sends alerts from stored data, and the cron JSON shows `scrape.ok: false`. Update `src/scraper/investorgain.ts` and the fixtures in `tests/fixtures/`.
- Scraping is limited to one fetch per page per tick, plus at most `DETAIL_FETCH_LIMIT` (default 3) detail pages. Respect the site's terms of use.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `BOT_TOKEN` | ✅ | Telegram bot token |
| `TELEGRAM_WEBHOOK_SECRET` | Webhook | Webhook secret header value |
| `CRON_SECRET` | ✅ | Bearer token for `/api/cron/tick` |
| `DATABASE_URL` | ✅ | Pooled Postgres URL (Vercel) or direct Postgres URL (VPS) |
| `DIRECT_URL` | Vercel | Direct Postgres URL for `prisma db push`/`migrate` (defaults to `DATABASE_URL` on VPS) |
| `BOT_MODE` | VPS | `polling` (default, clears old webhook) or `webhook` |
| `PORT` / `HOST` | VPS | HTTP bind address (default `3180` / `0.0.0.0`) |
| `CRON_INTERVAL_MINUTES` | VPS | Internal scheduler interval (default `15`; `0` disables) |
| `RUN_TICK_ON_STARTUP` | VPS | Run one tick 2s after boot (default `true`) |
| `AUTO_SET_WEBHOOK` | VPS | In webhook mode, register `PUBLIC_URL/api/webhook` on boot (default `true`) |
| `AUTO_MIGRATE` | Docker | Run `prisma db push` on container start (default `true`) |
| `BOT_USERNAME` | – | Bot username for deep links (default: from `getMe`) |
| `PUBLIC_URL` | – | Deployment URL for `set-webhook` / auto-webhook |
| `GMP_SOURCE_URL`, `SUBSCRIPTION_SOURCE_URL` | – | Override the data pages |
| `DETAIL_FETCH_LIMIT` | – | Max detail pages per tick (default `3` Vercel / `5` VPS) |
