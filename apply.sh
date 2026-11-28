#!/bin/sh
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ACTION="apply"
ORCA_DIR=""

if [ $# -gt 0 ]; then
  case "$1" in
    apply|install|restore|uninstall|status)
      ACTION="$1"
      shift
      ;;
  esac
fi

NEXT_IS_DIR=0
for arg in "$@"; do
  if [ "$NEXT_IS_DIR" -eq 1 ]; then
    ORCA_DIR="$arg"
    NEXT_IS_DIR=0
  elif [ "$arg" = "--orca-dir" ]; then
    NEXT_IS_DIR=1
  fi
done

find_node() {
  for base in "$ORCA_DIR" "/opt/server/orca-ide" "/opt/orca-ide"; do
    [ -n "$base" ] || continue
    if [ -f "$base/orcad/.runtime-node" ]; then
      ref=$(tr -d '\r\n' < "$base/orcad/.runtime-node")
      cand="$base/runtimes/node-$ref/bin/node"
      if [ -x "$cand" ]; then
        printf '%s\n' "$cand"
        return 0
      fi
    fi
    for cand in "$base"/runtimes/node-*/bin/node; do
      if [ -x "$cand" ]; then
        printf '%s\n' "$cand"
        return 0
      fi
    done
  done
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  return 1
}

NODE_BIN=$(find_node) || {
  echo "Error: Could not find Orca bundled Node or system node." >&2
  exit 1
}

exec "$NODE_BIN" "$SCRIPT_DIR/scripts/apply-codex-theme.mjs" "$ACTION" "$@"
