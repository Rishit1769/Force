#!/bin/bash
# FORCE host worker entry point. Uses the existing global ds and Hermes configuration.
set -euo pipefail
dir="$(cd -P -- "$(dirname -- "$0")" && pwd -P)"
source "$dir/worker.env"
exec "$FORCE_NODE" "$FORCE_WORKER_EXECUTOR" "$@"
