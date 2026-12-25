#!/bin/sh
set -eu

if [ -n "${DATABASE_URL:-}" ] && [ -z "${DIRECT_URL:-}" ]; then
  export DIRECT_URL="$DATABASE_URL"
fi

if [ "${AUTO_MIGRATE:-true}" = "true" ]; then
  echo "[entrypoint] syncing Prisma schema..."
  ./node_modules/.bin/prisma db push --skip-generate
fi

exec node dist/src/server.js
