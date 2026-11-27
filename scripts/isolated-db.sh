#!/usr/bin/env bash
# Run a command against a throwaway MariaDB that is the ONLY database it can possibly reach.
#
#   scripts/isolated-db.sh <command> [args...]
#   scripts/isolated-db.sh bash -c 'cd App_backend && npx jest'
#
# Why: this machine's own MariaDB (TCP 3306 and /run/mysqld/mysqld.sock) can hold live databases. Environment
# variables or patching the database driver are not enough - a module ships its own driver and core has no
# DB_PORT. So the isolation is done by the operating system, with no change to any program:
#   - a new network namespace: only its own loopback exists. 127.0.0.1:3306 in here is the throwaway server,
#     every other address (including this machine's own LAN addresses, SMTP servers, GitHub) is unreachable;
#   - a new mount namespace: an empty tmpfs hides the real server's socket directory (unix sockets are files,
#     a network namespace alone would not stop them).
# FAIL CLOSED: each property is checked before anything is started, and any failed check stops the script.
# There is no fallback that runs the command without isolation. `mail` is replaced by a file, so nothing is sent.
#
# Exported for the command: DB_HOST DB_USER DB_PASSWORD DB_NAME (schema.sql already imported),
# MFF_TEST_DB_SOCKET (tests that write to a database connect through this and nothing else),
# MFF_ISOLATED_DB_DIR, MFF_ISOLATED_MAIL_LOG, MYSQL_UNIX_PORT.
set -euo pipefail

die() { echo "isolated-db: REFUSING TO RUN: $*" >&2; exit 90; }

if [ "${1:-}" != "--inside" ]; then
    [ $# -gt 0 ] || die "give a command to run"
    command -v unshare >/dev/null || die "unshare is not installed"
    HOST_NET_NS="$(readlink /proc/self/ns/net)"
    HOST_UID="$(id -u)"
    HOST_GID="$(id -g)"
    export HOST_NET_NS HOST_UID HOST_GID
    exec unshare --user --map-root-user --net --mount -- "$(readlink -f "$0")" --inside "$@"
fi
shift

REPO="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"

# ── the proof: nothing here can reach a database that existed before ─────────
[ -n "${HOST_NET_NS:-}" ] && [ "$(readlink /proc/self/ns/net)" != "$HOST_NET_NS" ] || die "not in a new network namespace"
ip link set lo up || die "cannot bring up the private loopback"
[ "$(ip -o link show | awk -F': ' '{print $2}' | tr '\n' ' ')" = "lo " ] || die "an interface other than loopback exists"
[ -z "$(ip route show)$(ip -6 route show | grep -v ' dev lo ' || true)" ] || die "a network route exists"
for dir in /run/mysqld /var/run/mysqld /var/lib/mysql; do
    [ -d "$dir" ] || continue
    mountpoint -q "$dir" || mount -t tmpfs tmpfs "$dir" || die "cannot hide $dir"
    [ -z "$(ls -A "$dir")" ] || die "$dir is not empty"
done
for sock in /tmp/mysql.sock /tmp/mysqld.sock /run/mariadb.sock; do
    [ ! -S "$sock" ] || die "a database socket is visible at $sock"
done
if (exec 3<>/dev/tcp/127.0.0.1/3306) 2>/dev/null; then die "something already answers on 127.0.0.1:3306"; fi
echo "isolated-db: checked - own network namespace (loopback only, no route), real server socket hidden, 3306 silent" >&2

# ── the throwaway server ────────────────────────────────────────────────────
D="$(mktemp -d /tmp/mffiso.XXXXXX)"
SERVER_PID=""
CHILD_PID=""
cleanup() {
    [ -z "$CHILD_PID" ] || kill "$CHILD_PID" 2>/dev/null || true
    if [ -n "$SERVER_PID" ]; then
        kill "$SERVER_PID" 2>/dev/null || true
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    case "$D" in /tmp/mffiso.*) rm -rf "$D" ;; esac
}
trap cleanup EXIT
trap 'exit 143' TERM INT HUP

mariadb-install-db --no-defaults --user=root --datadir="$D/data" --auth-root-authentication-method=normal --skip-test-db >"$D/install.log" 2>&1 \
    || { cat "$D/install.log" >&2; die "mariadb-install-db failed"; }
/usr/sbin/mariadbd --no-defaults --user=root --datadir="$D/data" --socket="$D/db.sock" --pid-file="$D/db.pid" \
    --bind-address=127.0.0.1 --port=3306 --log-error="$D/server.log" &
SERVER_PID=$!
sql() { mariadb --no-defaults -S "$D/db.sock" -u root "$@"; }
for _ in $(seq 1 100); do
    sql -e 'select 1' >/dev/null 2>&1 && break
    kill -0 "$SERVER_PID" 2>/dev/null || { cat "$D/server.log" >&2; die "the throwaway server stopped"; }
    read -r -t 0.2 <> <(:) || true
done
[ "$(sql -N -e 'select @@datadir')" = "$D/data/" ] || die "the server answering is not the throwaway one"

PASS="t$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"
sql -e "CREATE DATABASE mff_test CHARACTER SET utf8mb4;
        CREATE USER 'mff'@'localhost' IDENTIFIED BY '$PASS'; CREATE USER 'mff'@'127.0.0.1' IDENTIFIED BY '$PASS';
        GRANT ALL PRIVILEGES ON *.* TO 'mff'@'localhost'; GRANT ALL PRIVILEGES ON *.* TO 'mff'@'127.0.0.1';"
sql mff_test < "$REPO/App_backend/install/schema.sql"
echo "isolated-db: throwaway MariaDB ready in $D (database mff_test, schema.sql imported)" >&2

mkdir -p "$D/bin"
cat > "$D/bin/mail" <<'MAIL'
#!/bin/sh
{ printf '=== mail %s\n' "$*"; cat; printf '\n'; } >> "$MFF_ISOLATED_MAIL_LOG"
MAIL
chmod +x "$D/bin/mail"

export DB_HOST=127.0.0.1 DB_USER=mff DB_PASSWORD="$PASS" DB_NAME=mff_test
export MFF_TEST_DB_SOCKET="$D/db.sock" MFF_ISOLATED_DB_DIR="$D" MFF_ISOLATED_MAIL_LOG="$D/mail.log"
export MYSQL_UNIX_PORT="$D/db.sock" PATH="$D/bin:$PATH"

# The command runs as the normal user again, in a nested user namespace: programs behave as they usually do (not as
# root), and it has no privilege over the network or mount namespace, so it cannot undo the isolation.
unshare --user --map-user="$HOST_UID" --map-group="$HOST_GID" -- "$@" &
CHILD_PID=$!
STATUS=0
wait "$CHILD_PID" || STATUS=$?
CHILD_PID=""
exit "$STATUS"
