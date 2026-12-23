#!/bin/bash
# TEST ONLY. Two throwaway Postgres clusters that look like two Supabase projects.
#   clusters.sh start | stop      (stop also deletes them)
# Only connections with a password over TLS are let in from the network side,
# as on a hosted project. `postgres` is not a superuser.
set -euo pipefail
export BIN=${PGBIN:-/usr/lib/postgresql/16/bin} DIR=${MOVE_TEST_DIR:-/var/lib/postgresql/move-test} OLD_PORT=${OLD_PORT:-55911} NEW_PORT=${NEW_PORT:-55912}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
as_pg() { if [ "$(id -u)" = 0 ]; then runuser -u postgres -- "$@"; else "$@"; fi; }

start_one() { # name port is_old
  local d=$DIR/$1
  as_pg mkdir -p "$d"
  # Sorted by ICU, as production is. SORT_NEW=libc: a new project that sorts in another way.
  local sort=icu; [ "$1" = new ] && sort=${SORT_NEW:-icu}
  as_pg "$BIN/initdb" -D "$d/data" -U supabase_admin -A trust -E UTF8 --locale=C.UTF-8 --locale-provider="$sort" $([ "$sort" = icu ] && echo --icu-locale=en-US) >/dev/null
  (cd "$d" && as_pg openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=localhost -keyout data/server.key -out data/server.crt 2>/dev/null)
  as_pg chmod 600 "$d/data/server.key"
  printf 'local all all trust\nhostssl all all 127.0.0.1/32 scram-sha-256\nhost all all all reject\n' | as_pg tee "$d/data/pg_hba.conf" >/dev/null
  as_pg tee -a "$d/data/postgresql.conf" >/dev/null <<CONF
port = $2
listen_addresses = '127.0.0.1'
unix_socket_directories = '$DIR'
ssl = on
max_connections = 60
shared_buffers = 224MB
max_wal_size = 4GB
fsync = off
shared_preload_libraries = 'pg_stat_statements'
pg_stat_statements.track = 'all'
log_statement = 'all'
log_line_prefix = '%u '
statement_timeout = '2min'
CONF
  as_pg "$BIN/pg_ctl" -D "$d/data" -l "$d/log" -w start >/dev/null
  "$BIN/psql" -h "$DIR" -p "$2" -U supabase_admin -d postgres -X -q -v is_old="$3" -f "$here/platform.sql"
}

case ${1:-} in
  start) start_one old "$OLD_PORT" true; start_one new "$NEW_PORT" false ;;
  stop)  for s in old new; do [ -d "$DIR/$s/data" ] && as_pg "$BIN/pg_ctl" -D "$DIR/$s/data" -m immediate stop >/dev/null 2>&1 || true; done; rm -rf "$DIR" ;;
  *) echo "usage: clusters.sh start|stop"; exit 2 ;;
esac
