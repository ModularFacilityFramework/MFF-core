#!/usr/bin/env bash
# MFF-core installer: takes a fresh Debian 12/13 machine to a running production deployment
# (Node 20 via nvm, MariaDB, Apache, the app's settings file, database, first administrator,
# frontend build, systemd service) by asking plain-English questions. Safe to run again: it
# backs up and re-reads the existing settings, skips what is already done, and never replaces
# your secrets. See README.md ("Install with the installer") for the full walk-through.
#
#   bash scripts/install.sh [options]        (run as your normal user - it uses sudo where needed)
#
# Options
#   --dry-run          Show every step and the files it would write; change nothing.
#   --yes              Do not ask questions: use --answers values, existing settings or defaults.
#   --answers FILE     KEY=value answers (see scripts/installer/answers.example); implies --yes.
#   --stage-dir DIR    Write the systemd/Apache files under DIR instead of /etc, and do not
#                      enable, reload or start anything (for testing the installer itself). The
#                      Apache/systemd files used to find taken ports are then looked up under DIR/etc too.
#   --skip-packages    Do not install system packages with apt (MariaDB, Apache, git, curl...).
#   --skip-database    Do not touch MariaDB: no database, no admin user.
#   --skip-admin       Do not create the first administrator account.
#   --skip-npm         Do not run npm ci.
#   --skip-build       Do not build the frontend.
#   --no-start         Write everything but do not (re)start the service or run the final checks.
#   -h, --help         This text.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HELPER="$ROOT_DIR/scripts/installer/configure.js"
ENV_FILE="$ROOT_DIR/App_backend/.env"
NVM_VERSION="v0.40.3"

DRY_RUN=0; UNATTENDED=0; ANSWERS=""; STAGE_DIR=""
SKIP_PACKAGES=0; SKIP_DATABASE=0; SKIP_ADMIN=0; SKIP_NPM=0; SKIP_BUILD=0; NO_START=0
TMP_FILES=()
SUDO_KEEPALIVE_PID=""
TOTAL_STEPS=11
STEP=0
CHECK_FAILS=0

usage() { sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
    case "$1" in
        --dry-run) DRY_RUN=1 ;;
        --yes|--defaults) UNATTENDED=1 ;;
        --answers) ANSWERS="${2:?--answers needs a file}"; UNATTENDED=1; shift ;;
        --stage-dir) STAGE_DIR="${2:?--stage-dir needs a directory}"; shift ;;
        --skip-packages) SKIP_PACKAGES=1 ;;
        --skip-database) SKIP_DATABASE=1; SKIP_ADMIN=1 ;;
        --skip-admin) SKIP_ADMIN=1 ;;
        --skip-npm) SKIP_NPM=1 ;;
        --skip-build) SKIP_BUILD=1 ;;
        --no-start) NO_START=1 ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown option: $1 (try --help)" >&2; exit 64 ;;
    esac
    shift
done
[ -z "$STAGE_DIR" ] || { mkdir -p "$STAGE_DIR"; STAGE_DIR="$(cd "$STAGE_DIR" && pwd)"; NO_START=1; }
if [ -n "$ANSWERS" ]; then
    [ -r "$ANSWERS" ] || { echo "Cannot read the answers file: $ANSWERS" >&2; exit 64; }
    ANSWERS="$(cd "$(dirname "$ANSWERS")" && pwd)/$(basename "$ANSWERS")"
fi

# ---------------------------------------------------------------- output helpers
if [ -t 1 ]; then B=$'\033[1m'; G=$'\033[32m'; Y=$'\033[33m'; R=$'\033[31m'; N=$'\033[0m'; else B=""; G=""; Y=""; R=""; N=""; fi
step() { STEP=$((STEP + 1)); printf '\n%s== Step %s of %s: %s ==%s\n' "$B" "$STEP" "$TOTAL_STEPS" "$1" "$N"; }
ok()   { printf '  %s[ok]%s %s\n' "$G" "$N" "$*"; }
note() { printf '  %s\n' "$*"; }
warn() { printf '  %s[!]%s %s\n' "$Y" "$N" "$*"; }
HANDLED=0
die()  { HANDLED=1; printf '\n%s[stopped]%s %s\n' "$R" "$N" "$*" >&2; exit 1; }
fail_check() { CHECK_FAILS=$((CHECK_FAILS + 1)); printf '  %s[FAILED]%s %s\n' "$R" "$N" "$*"; }

cleanup() {
    local rc=$?
    [ -z "$SUDO_KEEPALIVE_PID" ] || kill "$SUDO_KEEPALIVE_PID" 2>/dev/null || true
    [ ${#TMP_FILES[@]} -eq 0 ] || rm -f "${TMP_FILES[@]}" 2>/dev/null || true
    if [ "$rc" -ne 0 ] && [ "$HANDLED" = 0 ]; then
        printf '\n%s[stopped]%s A command failed (exit code %s) - its message is above. Nothing after it was run. The installer is safe to run again once the problem is fixed.\n' "$R" "$N" "$rc" >&2
    fi
}
trap cleanup EXIT

mktmp() { local f; f="$(mktemp)"; TMP_FILES+=("$f"); printf '%s' "$f"; }

# run: execute, or in --dry-run only show.
run() {
    if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] would run: %s\n' "$*"; else "$@"; fi
}

# ---------------------------------------------------------------- nvm / Node 20
# nvm is not written for "set -eu": every call goes through nvm_safe, which relaxes both for its duration.
load_nvm() {
    export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
    if [ -s "$NVM_DIR/nvm.sh" ]; then
        set +eu; . "$NVM_DIR/nvm.sh" >/dev/null 2>&1; set -eu
    fi
    type nvm >/dev/null 2>&1
}
nvm_safe() { local rc; set +eu; nvm "$@"; rc=$?; set -eu; return "$rc"; }

node20_bin() {
    local p
    p="$(nvm_safe which 20 2>/dev/null || true)"
    [ -x "$p" ] && "$p" -v 2>/dev/null | grep -q '^v20\.' && printf '%s' "$p"
}

HAVE_NODE20=0
# Always runs (even in --dry-run): read-only helper calls and the interview itself.
node20() { nvm_safe exec --silent 20 "$@"; }
helper() { node20 node "$HELPER" "$@" --root "$ROOT_DIR"; }
# Runs only for real: every npm/node command that changes something goes through nvm exec 20.
run20() {
    if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] would run: nvm exec 20 %s\n' "$*"; else node20 "$@"; fi
}
run20_in() {
    local dir="$1"; shift
    if [ "$DRY_RUN" = 1 ]; then printf '  [dry-run] would run (in %s): nvm exec 20 %s\n' "${dir#"$ROOT_DIR"/}" "$*"
    else ( cd "$dir" && node20 "$@" ); fi
}

# ---------------------------------------------------------------- packages
missing_pkgs() { local p; for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || printf '%s\n' "$p"; done; }
apt_install() {
    if [ "$SKIP_PACKAGES" = 1 ]; then note "skipping system packages ($*) - --skip-packages"; return; fi
    local pkgs; mapfile -t pkgs < <(missing_pkgs "$@")
    if [ ${#pkgs[@]} -eq 0 ]; then ok "already installed: $*"; return; fi
    note "installing: ${pkgs[*]}"
    run sudo apt-get update
    run sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y "${pkgs[@]}"
}

# ---------------------------------------------------------------- file installation
show_file() { sed 's/^/        | /' "$1"; }

# install_file SRC DEST : writes DEST (under --stage-dir when given), backing up a different existing one.
install_file() {
    local src="$1" dest="$2"
    if [ -n "$STAGE_DIR" ]; then
        dest="$STAGE_DIR$dest"
        run mkdir -p "$(dirname "$dest")"
        run cp "$src" "$dest"
        [ "$DRY_RUN" = 1 ] || ok "staged $dest"
        return
    fi
    if [ -r "$dest" ] && cmp -s "$src" "$dest"; then ok "$dest is already up to date"; return; fi
    if [ "$DRY_RUN" = 1 ]; then
        printf '  [dry-run] would write %s%s:\n' "$dest" "$([ -e "$dest" ] && echo " (backing up the existing file first)")"
        show_file "$src"
        return
    fi
    if [ -e "$dest" ]; then
        local bak; bak="$dest.bak-$(date +%Y%m%d-%H%M%S)"
        sudo cp -a "$dest" "$bak"; note "backed up the existing file to $bak"
    fi
    sudo install -m 644 "$src" "$dest"
    ok "wrote $dest"
}

wait_for_url() { # url seconds
    local url="$1" n="$2"
    while [ "$n" -gt 0 ]; do
        curl -fsS --max-time 3 -o /dev/null "$url" 2>/dev/null && return 0
        sleep 2; n=$((n - 2))
    done
    return 1
}

check_url() { # description url [curl args...]
    local what="$1" url="$2"; shift 2
    local out
    if out="$(curl -fsS --max-time 10 "$@" "$url" 2>&1)"; then ok "$what"; CHECK_OUT="$out"; return 0; fi
    fail_check "$what - ${out:-no answer} ($url)"; CHECK_OUT=""; return 1
}

# ================================================================= start
printf '%s\nMFF-core installer%s%s\n' "$B" "$([ "$DRY_RUN" = 1 ] && echo ' - DRY RUN, nothing will be changed')" "$N"
[ -t 0 ] || [ "$UNATTENDED" = 1 ] || die "No terminal to ask questions on. Run it in a terminal, or use --yes / --answers FILE."

step "Checking this machine"
[ "$(id -u)" -ne 0 ] || die "Run the installer as the normal user that will own the app, not as root. It uses sudo only for the few steps that need it."
INSTALL_USER="$(id -un)"
ok "installing as user '$INSTALL_USER' into $ROOT_DIR"
OS_ID=""; OS_VER=""
if [ -r /etc/os-release ]; then OS_ID="$(. /etc/os-release; printf '%s' "${ID:-}")"; OS_VER="$(. /etc/os-release; printf '%s' "${VERSION_ID:-}")"; fi
if [ "$OS_ID" = debian ] && { [ "$OS_VER" = 12 ] || [ "$OS_VER" = 13 ]; }; then ok "Debian $OS_VER"
else
    if [ "$SKIP_PACKAGES" = 1 ] || [ "$DRY_RUN" = 1 ]; then warn "This is not Debian 12/13 (found: ${OS_ID:-unknown} ${OS_VER}). Package installation is not supported here."
    else die "This installer supports Debian 12 and 13 (found: ${OS_ID:-unknown} ${OS_VER}). Use --skip-packages if you install MariaDB, Apache and Node yourself, or follow the manual steps in README.md."; fi
fi
if [ "$DRY_RUN" = 0 ] && [ -z "$STAGE_DIR" ]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is not installed or not usable by '$INSTALL_USER'."
    note "sudo will ask for your password once, for the system steps."
    sudo -v || die "sudo did not accept the password."
    ( while true; do sudo -n true 2>/dev/null; sleep 45; kill -0 "$$" 2>/dev/null || exit; done ) &
    SUDO_KEEPALIVE_PID=$!
fi

step "System tools (git, curl, openssl)"
apt_install git curl ca-certificates openssl

step "Node.js 20 (through nvm)"
if ! load_nvm; then
    note "nvm is not installed."
    run bash -c "curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/$NVM_VERSION/install.sh | bash"
    [ "$DRY_RUN" = 1 ] || load_nvm || die "nvm was installed but could not be loaded. Open a new terminal and run the installer again."
else
    ok "nvm $(nvm_safe --version)"
fi
if [ "$DRY_RUN" = 1 ] && ! type nvm >/dev/null 2>&1; then
    note "[dry-run] would then run: nvm install 20"
else
    NODE_BIN="$(node20_bin || true)"
    if [ -z "${NODE_BIN:-}" ]; then
        note "Node 20 is not installed."
        if [ "$DRY_RUN" = 1 ]; then note "[dry-run] would run: nvm install 20"; else nvm_safe install 20; fi
        [ "$DRY_RUN" = 1 ] || NODE_BIN="$(node20_bin || true)"
    fi
    if [ -n "${NODE_BIN:-}" ]; then HAVE_NODE20=1; ok "Node $("$NODE_BIN" -v) at $NODE_BIN"; fi
fi
NODE_BIN="${NODE_BIN:-<path to node 20, known after it is installed>}"
[ "$HAVE_NODE20" = 1 ] || [ "$DRY_RUN" = 1 ] || die "Node 20 could not be set up."

step "Your answers (App_backend/.env)"
STATE_FILE="$ROOT_DIR/App_backend/.install-choices"
if [ "$DRY_RUN" = 1 ]; then STATE_FILE="$(mktmp)"; fi
if [ "$HAVE_NODE20" = 1 ]; then
    iargs=(interview --state-file "$STATE_FILE")
    [ "$DRY_RUN" = 0 ] || iargs+=(--dry-run)
    [ "$UNATTENDED" = 0 ] || iargs+=(--unattended)
    [ -z "$ANSWERS" ] || iargs+=(--answers "$ANSWERS")
    [ "$SKIP_DATABASE" = 0 ] || iargs+=(--assume-db unknown)
    [ -z "$STAGE_DIR" ] || iargs+=(--scan-root "$STAGE_DIR")   # staged runs look for Apache/systemd files there
    [ -z "${MFF_TEST_SERVER_NAMES:-}" ] || iargs+=(--server-names "$MFF_TEST_SERVER_NAMES")   # tests only: fake list of database/user names
    rc=0; helper "${iargs[@]}" || rc=$?
    if [ "$rc" = 2 ]; then echo; echo "Stopped at your request. Nothing was changed."; exit 0; fi
    [ "$rc" = 0 ] || die "The questions did not finish. Nothing after this point was run."
    set +u; . "$STATE_FILE"; set -u
else
    note "[dry-run] Node 20 is not installed yet, so the questions cannot be shown here. On the real run they are asked now,"
    note "and the settings file App_backend/.env is written (an existing one is backed up first)."
    # Placeholders so the remaining dry-run steps can describe themselves.
    WEBSERVER=apache-rules; SERVICE_NAME="$(basename "$ROOT_DIR" | tr -c 'A-Za-z0-9_\n-' '-')-backend"; BACKEND_PORT=5000
    API_BASE_PATH=/api; PUBLIC_URL_PATH=/; PUBLIC_ORIGIN="https://$(hostname)"; SERVER_NAME=""
fi
ASSUME_ARGS=(); [ "$SKIP_DATABASE" = 0 ] || ASSUME_ARGS=(--assume-db unknown)
DRY_ARGS=(); [ "$DRY_RUN" = 0 ] || DRY_ARGS=(--dry-run)

step "Database server and web server (system packages)"
if [ "$SKIP_DATABASE" = 1 ]; then note "skipping MariaDB - --skip-database"
else
    apt_install mariadb-server
    run sudo systemctl enable --now mariadb
fi
if [ "$WEBSERVER" != none ]; then
    apt_install apache2
    if [ -z "$STAGE_DIR" ]; then
        run sudo a2enmod proxy proxy_http proxy_wstunnel headers ssl rewrite
        run sudo systemctl enable --now apache2
    else note "staging: not enabling Apache modules"; fi
else note "web server left to you - not installing Apache"; fi

step "Installing the app's dependencies (npm ci)"
if [ "$SKIP_NPM" = 1 ]; then note "skipping - --skip-npm"
else
    run20 npm --prefix "$ROOT_DIR/App_backend" ci
    run20 npm --prefix "$ROOT_DIR/App_frontend" ci
fi

step "Database and first administrator"
if [ "$SKIP_DATABASE" = 1 ]; then note "skipping - --skip-database"
elif [ "$HAVE_NODE20" = 0 ]; then note "[dry-run] would create the database and user, import the schema"
else
    DB_STATUS="$(helper db-status "${DRY_ARGS[@]}" "${ASSUME_ARGS[@]}" | tail -n 1)"
    case "$DB_STATUS" in
        ready) ok "the database already contains the core tables - not creating it again" ;;
        *)     note "creating the database and its user (MariaDB, through sudo) - skipped when the core tables already exist"
               run20_in "$ROOT_DIR/App_backend/install" node setup-database.js ;;
    esac
    if [ "$SKIP_ADMIN" = 1 ]; then note "skipping the administrator account - --skip-admin"
    elif [ "$DRY_RUN" = 1 ]; then note "[dry-run] would ask for the first administrator's details and create that account"
    else
        aargs=(admin); [ "$UNATTENDED" = 0 ] || aargs+=(--unattended); [ -z "$ANSWERS" ] || aargs+=(--answers "$ANSWERS")
        helper "${aargs[@]}" || die "The administrator account was not created. Re-run the installer to try again (the database is kept)."
    fi
fi

step "Building the website"
if [ "$SKIP_BUILD" = 1 ]; then note "skipping - --skip-build"
else ( cd "$ROOT_DIR" && run20 npm run build ); fi

step "Background service (systemd)"
if [ "$HAVE_NODE20" = 0 ]; then note "[dry-run] would write /etc/systemd/system/<name>.service running the backend with the Node 20 found above"
else
    UNIT_TMP="$(mktmp)"
    helper render-unit --state-file "$STATE_FILE" --user "$INSTALL_USER" --node-bin "$NODE_BIN" > "$UNIT_TMP"
    UNIT_NAME="$SERVICE_NAME.service"
    install_file "$UNIT_TMP" "/etc/systemd/system/$UNIT_NAME"
    if [ -z "$STAGE_DIR" ]; then
        run sudo systemctl daemon-reload
        run sudo systemctl enable "$UNIT_NAME"
    fi
fi

step "Web server rules (Apache)"
if [ "$WEBSERVER" = none ]; then
    note "left to you. The rules to copy into your web server are in README.md (\"Manual installation\")."
elif [ "$HAVE_NODE20" = 0 ]; then note "[dry-run] would write the Apache rules for your chosen paths, run configtest, then reload Apache"
else
    APACHE_TMP="$(mktmp)"
    helper render-apache --state-file "$STATE_FILE" > "$APACHE_TMP"
    CONF_NAME="$SERVICE_NAME-web"
    if [ "$WEBSERVER" = apache-site ]; then CONF_DEST="/etc/apache2/sites-available/$CONF_NAME.conf"; ENABLE=a2ensite; DISABLE=a2dissite
    else CONF_DEST="/etc/apache2/conf-available/$CONF_NAME.conf"; ENABLE=a2enconf; DISABLE=a2disconf; fi
    if [ -z "$STAGE_DIR" ] && [ "$DRY_RUN" = 0 ] && sudo grep -rIlE "^[[:space:]]*ProxyPass[[:space:]]+${API_BASE_PATH}[[:space:]]" /etc/apache2 2>/dev/null | grep -qv "/$CONF_NAME.conf"; then
        warn "Another Apache configuration already proxies $API_BASE_PATH. Two rules for one path conflict - pick a different backend path, or remove the old rule."
    fi
    install_file "$APACHE_TMP" "$CONF_DEST"
    if [ -z "$STAGE_DIR" ]; then
        run sudo "$ENABLE" "$CONF_NAME"
        if [ "$DRY_RUN" = 1 ]; then note "[dry-run] would then run: sudo apache2ctl configtest, and reload Apache if it passes"
        elif sudo apache2ctl configtest >/dev/null 2>&1; then
            sudo systemctl reload apache2; ok "Apache reloaded"
        else
            sudo "$DISABLE" "$CONF_NAME" >/dev/null 2>&1 || true
            sudo apache2ctl configtest || true
            die "Apache did not accept the new rules, so they were switched off again. The error is shown above; fix it and re-run the installer."
        fi
        if [ "$DRY_RUN" = 0 ] && [ "$SKIP_BUILD" = 0 ]; then
            BUILD_INDEX="$ROOT_DIR/App_frontend/build/index.html"
            if ! sudo -u www-data test -r "$BUILD_INDEX" 2>/dev/null; then
                warn "Apache's user (www-data) cannot read $BUILD_INDEX, so the website would show a 403 error."
                warn "A parent folder probably lacks 'search' permission for other users. Fix with:  chmod o+x $(dirname "$ROOT_DIR")  (and any other parent folder that blocks it)."
            fi
        fi
    fi
fi

step "Starting and checking"
if [ "$NO_START" = 1 ] || [ "$DRY_RUN" = 1 ]; then
    [ "$DRY_RUN" = 1 ] && note "[dry-run] would restart the service, then check the backend health page, /config, and the website through Apache" \
        || note "not starting anything (--no-start / --stage-dir)."
else
    UNIT_NAME="$SERVICE_NAME.service"
    sudo systemctl restart "$UNIT_NAME"
    BACKEND="http://127.0.0.1:$BACKEND_PORT$API_BASE_PATH"
    if wait_for_url "$BACKEND/health" 60; then
        check_url "backend answers on its private port" "$BACKEND/health"
        echo "$CHECK_OUT" | grep -q '"status":"ok"' && ok "health page says ok" || fail_check "health page did not say ok: $CHECK_OUT"
        check_url "configuration page ($API_BASE_PATH/config)" "$BACKEND/config"
    else
        fail_check "the backend did not start within a minute."
        note "Look at: sudo journalctl -u $SERVICE_NAME -n 50 --no-pager"
    fi
    if [ "$WEBSERVER" != none ]; then
        HOST_HDR="${SERVER_NAME:-$(printf '%s' "$PUBLIC_ORIGIN" | sed -E 's#^https?://##; s#:[0-9]+$##')}"
        check_url "backend reachable through Apache" "http://127.0.0.1$API_BASE_PATH/health" -H "Host: $HOST_HDR"
        SUB="$PUBLIC_URL_PATH"; [ "$SUB" = "/" ] && SUB=""
        check_url "website opens through Apache" "http://127.0.0.1$SUB/" -H "Host: $HOST_HDR"
        echo "$CHECK_OUT" | grep -qi 'id="root"' || fail_check "that page does not look like the app (no root element)"
        check_url "website files load from the right folder ($SUB/manifest.json)" "http://127.0.0.1$SUB/manifest.json" -H "Host: $HOST_HDR"
    fi
fi

# ================================================================= summary
echo
if [ "$DRY_RUN" = 1 ]; then
    printf '%sDry run finished. Nothing was changed.%s Run the same command without --dry-run to install.\n' "$B" "$N"
    exit 0
fi
printf '%s==================================================%s\n' "$B" "$N"
if [ "$CHECK_FAILS" -gt 0 ]; then printf '%s%s check(s) failed - see [FAILED] above.%s\n' "$R" "$CHECK_FAILS" "$N"; else printf '%sInstallation finished.%s\n' "$G" "$N"; fi
SUB_SHOW="$PUBLIC_URL_PATH"; [ "$SUB_SHOW" = "/" ] && SUB_SHOW=""
note "Open the app:            $PUBLIC_ORIGIN$SUB_SHOW"
note "Settings file:           $ENV_FILE  (backups: $ENV_FILE.bak-*)"
if [ "${NEW_ENCRYPTION_KEY:-no}" = yes ]; then
    warn "A new data encryption key was generated and is stored in $ENV_FILE. Back that file up somewhere safe NOW - without the key every uploaded file and two-factor secret becomes permanently unreadable."
else
    note "Keep safe:               the data encryption key inside that file - without it encrypted files cannot be recovered."
fi
note "Service:                 sudo systemctl status $SERVICE_NAME   |   sudo journalctl -u $SERVICE_NAME -f"
note "Update later:            git pull, then see README.md > Deploying an update (or run this installer again)."
case "$PUBLIC_ORIGIN" in
    https://*) [ "$WEBSERVER" = apache-site ] && warn "Your address is https:// but the new Apache site only listens on plain HTTP (port 80). Add a certificate, for example: sudo apt install certbot python3-certbot-apache && sudo certbot --apache" ;;
esac
note "Modules (later):         once you can sign in, follow README.md > \"After install: modules\"."
[ "$CHECK_FAILS" -eq 0 ] || exit 1
