#!/bin/sh
set -e
echo "▶ Waiting for Postgres..."
until nc -z "${POSTGRES_HOST:-db}" "${POSTGRES_PORT:-5432}" 2>/dev/null; do sleep 1; done
echo "✓ Postgres is up."
npx prisma generate
if [ -d prisma/migrations ] && [ -n "$(ls -A prisma/migrations 2>/dev/null)" ]; then
  npx prisma migrate deploy
else
  npx prisma db push --skip-generate --accept-data-loss
fi
echo "▶ Seeding (idempotent)..."
npm run db:seed || echo "seed skipped"
exec npm run dev -- --hostname 0.0.0.0 --port 3000
