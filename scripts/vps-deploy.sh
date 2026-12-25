#!/bin/sh
set -eu

APP_DIR="${APP_DIR:-/opt/ipo_tele}"
DEPLOY_MODE="${DEPLOY_MODE:-auto}"
TARGET_SHA="${TARGET_SHA:-}"

echo "[deploy] starting deployment in ${APP_DIR} (mode=${DEPLOY_MODE})"

if [ ! -d "$APP_DIR/.git" ]; then
  echo "[deploy] ERROR: ${APP_DIR} is not a git clone. Clone the repository and create ${APP_DIR}/.env on the VPS first." >&2
  exit 1
fi

cd "$APP_DIR"

if [ ! -f ".env" ]; then
  echo "[deploy] ERROR: ${APP_DIR}/.env not found. Copy .env.example to .env and fill in BOT_TOKEN / CRON_SECRET first." >&2
  exit 1
fi

# Read configured PORT from .env if present (defaults to 3000)
PORT_LINE="$(grep -E '^[[:space:]]*PORT[[:space:]]*=' .env | tail -n 1 || true)"
HEALTH_PORT="$(printf '%s' "$PORT_LINE" | sed -E 's/^[[:space:]]*PORT[[:space:]]*=[[:space:]]*["'\'']?([0-9]+)["'\'']?.*$/\1/')"
if [ -z "$HEALTH_PORT" ]; then
  HEALTH_PORT=3000
fi

echo "[deploy] syncing git repository..."
git fetch --prune origin main
git checkout -f main
if [ -n "$TARGET_SHA" ]; then
  git reset --hard "$TARGET_SHA"
else
  git reset --hard origin/main
fi
echo "[deploy] checked out $(git rev-parse --short HEAD)"

# Auto-detect active runtime on the VPS when DEPLOY_MODE=auto
if [ "$DEPLOY_MODE" = "auto" ]; then
  if command -v pm2 >/dev/null 2>&1 && pm2 describe ipo-tele >/dev/null 2>&1; then
    DEPLOY_MODE="pm2"
  elif command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet ipo-tele 2>/dev/null; then
    DEPLOY_MODE="systemd"
  elif command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    DEPLOY_MODE="docker"
  else
    echo "[deploy] ERROR: Could not auto-detect docker compose, pm2 (ipo-tele), or systemd (ipo-tele). Set VPS_DEPLOY_MODE secret explicitly." >&2
    exit 1
  fi
  echo "[deploy] auto-detected runtime: ${DEPLOY_MODE}"
fi

# Ensure DIRECT_URL defaults to DATABASE_URL for bare-metal Prisma schema pushes
load_db_env() {
  DB_LINE="$(grep -E '^[[:space:]]*DATABASE_URL[[:space:]]*=' .env | tail -n 1 || true)"
  DIRECT_LINE="$(grep -E '^[[:space:]]*DIRECT_URL[[:space:]]*=' .env | tail -n 1 || true)"
  if [ -n "$DB_LINE" ] && [ -z "$DIRECT_LINE" ]; then
    DB_VAL="$(printf '%s' "$DB_LINE" | sed -E 's/^[[:space:]]*DATABASE_URL[[:space:]]*=[[:space:]]*//; s/^["'\'']//; s/["'\'']$//')"
    export DIRECT_URL="$DB_VAL"
  fi
}

case "$DEPLOY_MODE" in
  docker)
    echo "[deploy] rebuilding & starting containers via Docker Compose..."
    docker compose up -d --build --remove-orphans
    docker image prune -f >/dev/null 2>&1 || true
    ;;
  pm2)
    echo "[deploy] building & reloading via PM2..."
    load_db_env
    npm ci
    npm run build:vps
    npx prisma db push --skip-generate
    if pm2 describe ipo-tele >/dev/null 2>&1; then
      pm2 reload ipo-tele --update-env
    else
      pm2 start ecosystem.config.cjs
    fi
    pm2 save
    ;;
  systemd)
    echo "[deploy] building & restarting systemd service ipo-tele..."
    load_db_env
    npm ci
    npm run build:vps
    npx prisma db push --skip-generate
    sudo -n systemctl restart ipo-tele
    ;;
  *)
    echo "[deploy] ERROR: Unknown DEPLOY_MODE '${DEPLOY_MODE}' (expected auto, docker, pm2, or systemd)." >&2
    exit 1
    ;;
esac

HEALTH_URL="http://127.0.0.1:${HEALTH_PORT}/api/health"
echo "[deploy] waiting for healthcheck at ${HEALTH_URL}..."
ATTEMPT=0
while [ "$ATTEMPT" -lt 20 ]; do
  ATTEMPT=$((ATTEMPT + 1))
  if RESPONSE="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null)" && printf '%s' "$RESPONSE" | grep -q '"ok":true'; then
    echo "[deploy] ✅ healthy on attempt ${ATTEMPT}: ${RESPONSE}"
    exit 0
  fi
  sleep 2
done

echo "[deploy] ❌ healthcheck failed after 40s! Recent logs:" >&2
case "$DEPLOY_MODE" in
  docker) docker compose logs --tail=60 bot >&2 || true ;;
  pm2) pm2 logs ipo-tele --lines 60 --nostream >&2 || true ;;
  systemd) journalctl -u ipo-tele -n 60 --no-pager >&2 || true ;;
esac
exit 1
