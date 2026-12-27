# Shared by the daily builder and the spot/fixed graph's catch-up for older images.
worker_script() (
  set -eo pipefail
  local dir
  dir=$(mktemp -d) || exit 1
  trap 'rm -rf "$dir"' EXIT
  bun "$1/golden-worker.ts" prepare "$dir"
)
