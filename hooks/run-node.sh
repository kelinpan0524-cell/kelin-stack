#!/bin/sh
# WorkBuddy desktop launches without login-shell PATH; locate WorkBuddy-managed or system node.
set -e

resolve_from_extra_paths() {
  paths=${WORKBUDDY_EXTRA_PATHS:-}
  [ -n "$paths" ] || return 1
  (
    IFS=:
    for d in $paths; do
      if [ -n "$d" ] && [ -x "$d/node" ]; then
        printf '%s\n' "$d/node"
        exit 0
      fi
    done
    exit 1
  )
}

resolve_from_managed_dirs() {
  root=${WORKBUDDY_CONFIG_DIR:-${CODEBUDDY_CONFIG_DIR:-$HOME/.workbuddy}}
  versions_dir="$root/binaries/node/versions"
  [ -d "$versions_dir" ] || return 1

  names=""
  for dir in "$versions_dir"/*/; do
    [ -d "$dir" ] || continue
    name=${dir%/}
    name=${name##*/}
    case "$name" in
      *.installing.*|*.__extract_temp__*) continue ;;
    esac
    names="$names$name
"
  done
  [ -n "$names" ] || return 1

  for ver in $(printf '%s' "$names" | sort -t. -k1,1nr -k2,2nr -k3,3nr); do
    candidate="$versions_dir/$ver/bin/node"
    if [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

resolve_from_common() {
  for candidate in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.local/bin/node"; do
    if [ -n "$candidate" ] && [ -x "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

NODE_BIN=$(resolve_from_extra_paths || resolve_from_managed_dirs || resolve_from_common || true)

if [ -z "$NODE_BIN" ]; then
  echo "[kelin-stack] cannot locate node (checked WORKBUDDY_EXTRA_PATHS, ~/.workbuddy/binaries/node, PATH, and standard paths)" >&2
  exit 127
fi

exec "$NODE_BIN" "$@"
