#!/bin/sh
set -eu

AUTH_HOME="${HOME:-/auth}"
DATA_PATH="${DATA_DIR:-/data}"

export HOME="$AUTH_HOME"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$AUTH_HOME/.config}"
export XDG_DATA_HOME="${XDG_DATA_HOME:-$AUTH_HOME/.local/share}"
export XDG_STATE_HOME="${XDG_STATE_HOME:-$AUTH_HOME/.local/state}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$AUTH_HOME/.cache}"

for dir in \
  "$AUTH_HOME/.gemini" \
  "$XDG_CONFIG_HOME" \
  "$XDG_DATA_HOME" \
  "$XDG_STATE_HOME" \
  "$XDG_CACHE_HOME"; do
  if ! mkdir -p "$dir" 2>/dev/null; then
    echo "Error: cannot create directory '$dir' as uid=$(id -u) gid=$(id -g)." >&2
    echo "If using NAS bind mounts, ensure the host /auth directory is writable by $(id -u):$(id -g) or set 'user:' in compose.yaml." >&2
    exit 1
  fi
done

if [ ! -w "$AUTH_HOME" ]; then
  echo "Error: auth directory '$AUTH_HOME' is not writable by uid=$(id -u) gid=$(id -g)." >&2
  echo "If using NAS bind mounts, run: chown -R $(id -u):$(id -g) <host-auth-dir>" >&2
  exit 1
fi

if [ "${1:-}" != "agy-login" ]; then
  if ! mkdir -p "$DATA_PATH" 2>/dev/null || [ ! -w "$DATA_PATH" ]; then
    echo "Error: data directory '$DATA_PATH' is not writable by uid=$(id -u) gid=$(id -g)." >&2
    echo "If using NAS bind mounts, ensure the host /data directory is writable by $(id -u):$(id -g) or set 'user:' in compose.yaml." >&2
    exit 1
  fi
fi

exec "$@"
