#!/usr/bin/env bash
# Database tests: a fresh local PostgreSQL 16 with stand-ins for what Supabase provides
# (supabase-stub.sql), every migration in supabase/migrations, then each test file given.
#   bash tests/sql/run.sh tests/sql/invited-workspaces.sql
# Needs PostgreSQL 16 installed (apt install postgresql-16); runs as the "postgres" user when
# started as root. Nothing touches the real database. Not part of `npm test`.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(cd "$HERE/../.." && pwd)"
D="${PGTEST_DIR:-/tmp/baba-pgtest}"; PORT="${PGTEST_PORT:-55432}"; BIN=/usr/lib/postgresql/16/bin
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }
as_pg "$BIN/pg_ctl" -D "$D" stop -m immediate >/dev/null 2>&1 || true
rm -rf "$D"; mkdir -p "$D"; [ "$(id -u)" = 0 ] && chown postgres "$D"
as_pg "$BIN/initdb" -D "$D" -A trust -U postgres >/dev/null
as_pg "$BIN/pg_ctl" -D "$D" -o "-p $PORT -k /tmp" -l "$D.log" start -w >/dev/null
trap 'as_pg "$BIN/pg_ctl" -D "$D" stop -m fast >/dev/null' EXIT
P=(psql -h /tmp -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${P[@]}" -f "$HERE/supabase-stub.sql" >/dev/null
for m in "$ROOT"/supabase/migrations/*.sql; do
  "${P[@]}" -f "$m" >/dev/null 2>"$D.err" || { echo "Migration failed: $m"; tail -5 "$D.err"; exit 2; }
done
echo "All migrations loaded"
status=0
for t in "$@"; do "${P[@]}" -f "$t" || status=1; done
exit $status
