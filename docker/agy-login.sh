#!/bin/sh
set -eu

AUTH_HOME="${HOME:-/auth}"
export HOME="$AUTH_HOME"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$AUTH_HOME/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-$AUTH_HOME/.local/share}"
export XDG_STATE_HOME="${XDG_STATE_HOME:-$AUTH_HOME/.local/state}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$AUTH_HOME/.cache}"
export AGY_CLI_DISABLE_AUTO_UPDATE="${AGY_CLI_DISABLE_AUTO_UPDATE:-true}"
export SSH_CONNECTION="${SSH_CONNECTION:-127.0.0.1 0 127.0.0.1 22}"
export TERM="${TERM:-xterm-256color}"

mkdir -p \
  "$AUTH_HOME/.gemini" \
  "$XDG_CONFIG_HOME" \
  "$XDG_DATA_HOME" \
  "$XDG_STATE_HOME" \
  "$XDG_CACHE_HOME"

show_help() {
  cat <<'EOF'
Usage: agy-login [--check | --help]

Interactive headless OAuth login helper for Antigravity CLI inside Docker.
Credentials are stored via Linux agy's native file-based token storage under /auth.

Commands:
  agy-login          Launch interactive headless OAuth login (requires -it TTY).
                     Inside agy, select "Google OAuth", open the printed URL in your
                     local browser, paste the authorization code back, then type /exit.
                     To sign out or switch accounts, run /logout inside agy.
  agy-login --check  Verify stored authentication non-interactively via /usage.
  agy-login --help   Show this help message.
EOF
}

check_auth() {
  node --input-type=module -e '
import { Collector } from "/app/service/collector.mjs";
const timeout = Math.max(1000, Number(process.env.CLI_TIMEOUT_SECONDS || 45) * 1000);
const collector = new Collector({ timeout, agy: process.env.AGY_BIN || "agy" });
const snap = await collector.collect();
if (snap.usage && Array.isArray(snap.usage.groups) && snap.usage.groups.length > 0) {
  console.log(`OK: Antigravity CLI authenticated (${snap.usage.groups.length} quota groups, updatedAt=${snap.usage.updatedAt || "n/a"}).`);
  process.exit(0);
}
const code = snap.error?.code || "authentication_required";
console.error(`NOT AUTHENTICATED: ${code}`);
process.exit(1);
'
}

case "${1:-}" in
  -h|--help)
    show_help
    exit 0
    ;;
  --check)
    check_auth
    exit $?
    ;;
  "")
    ;;
  *)
    echo "Unknown option: $1" >&2
    show_help >&2
    exit 2
    ;;
esac

if [ ! -t 0 ] || [ ! -t 1 ]; then
  echo "Error: agy-login requires an interactive terminal (TTY)." >&2
  echo "Run: docker compose run --rm -it monitor agy-login" >&2
  echo "Or (when monitor is already running): docker compose exec -it monitor agy-login" >&2
  echo "To check login status non-interactively: docker compose run --rm monitor agy-login --check" >&2
  exit 1
fi

echo "Starting Antigravity CLI headless OAuth login (persisted in $AUTH_HOME)..."
echo "1. Choose 'Google OAuth', open the URL in your local browser, and sign in."
echo "2. Copy the authorization code from the browser and paste it into this terminal."
echo "3. Once signed in, type /exit (or press Ctrl+D twice) to finish and verify."
echo ""

cd /tmp
set +e
"${AGY_BIN:-agy}"
agy_rc=$?
set -e

if [ "$agy_rc" -ne 0 ]; then
  exit "$agy_rc"
fi

echo ""
echo "Verifying Antigravity CLI authentication..."
if check_auth; then
  echo "Credentials are persisted in $AUTH_HOME."
  echo "If the monitor service is already running, restart it to poll immediately:"
  echo "  docker compose restart monitor"
  exit 0
else
  echo "No valid Antigravity session detected yet. Run 'agy-login' again to complete OAuth sign-in." >&2
  exit 1
fi
