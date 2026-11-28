#!/bin/bash
# Runs from the read-only tools directory of a single FORCE launch.
set -euo pipefail
dir="$(cd -P -- "$(dirname -- "$0")" && pwd -P)"
source "$dir/worker.env"
case "$#" in
  1)
    [ "$1" = "--probe" ] || exit 2
    exec /bin/bash "$dir/ds" --probe
    ;;
  2)
    [[ "$1" = /* && "$2" = /* && "$1" != "$2" ]] || exit 2
    cd "$FORCE_REPO"
    if /bin/bash "$dir/ds" --brief "$1" > "$2" 2>&1; then rc=0; else rc=$?; fi
    printf 'EXIT=%s\n' "$rc" >> "$2"
    exit "$rc"
    ;;
  *) printf '%s\n' 'Usage: run-worker.sh <absolute brief> <absolute output>' >&2; exit 2 ;;
esac
