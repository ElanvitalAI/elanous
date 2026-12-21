# Shared by the daily builder and the spot/fixed graph's catch-up for older images.
worker_script() (
  set -eo pipefail
  local dir
  dir=$(mktemp -d) || exit 1
  trap 'rm -rf "$dir"' EXIT
  bun "$1/golden-worker.ts" stage "$dir" || exit 1
  bash "$1/golden-secret-scan.sh" "$dir" >/dev/null || exit 1
  bun "$1/golden-worker.ts" setup "$dir"
)
