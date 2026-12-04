#!/bin/bash
# Run AFTER `docker compose up -d` in this folder (supabase/). Applies app schema + creates the snapshot bucket.
set -e
cd "$(dirname "$0")/.."
PSQL="docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1"

echo "== 1) pipeline schema (cameras, runs, events, ...)"
$PSQL < pipeline-1/sql/schema.sql

echo "== 2) storage bucket alpr-snapshots (private)"
$PSQL -c "insert into storage.buckets (id, name, public) values ('alpr-snapshots','alpr-snapshots', false) on conflict (id) do nothing;"

echo "== 3) frontend objects (views, users, watchlist, trigger)"
(cd next.js && npm install && npm run db:migrate)

echo "DONE"
