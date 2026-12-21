#!/bin/bash
# Build-time dependency preparation; boot only verifies the baked artifacts.
set -euo pipefail
mode=${1:?prepare or verify}; home=$(cd "${2:?worker home}" && pwd)
repo=$home/source; stamp=$repo/.git/spot-prewarm
export PATH="$home/.bun/bin:$PATH"
# Do not inherit the controller's credentials, package configuration, or operational state.
clean() { env -i HOME="$home" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ALLOW_PROTOCOL=file "$@"; }
fingerprint() {
  git -C "$repo" rev-parse HEAD
  sha256sum "$repo/bun.lock" "$repo/package.json" "$repo/.bun-version" | cut -d' ' -f1
  bun --version
  uname -sm
}
probe() {
  test -d "$repo/node_modules"
  test -x "$repo/node_modules/.bin/tsc"
  (cd "$repo" && clean bun node_modules/typescript/bin/tsc --version >/dev/null)
  clean "$home/.local/share/elanous/bin/elanous" --version
}
case "$mode" in
  prepare)
    rm -f "$stamp"
    test "$(bun --version)" = "$(cat "$repo/.bun-version")"
    (cd "$repo" && clean bun install --frozen-lockfile)
    mkdir -p "$home/.local/share/elanous/bin"
    cat > "$home/.local/share/elanous/bin/elanous" <<'LAUNCH'
#!/bin/bash
set -euo pipefail
home=$(cd "$(dirname "$0")/../../../.." && pwd)
export PATH="$home/.bun/bin:$PATH"
exec bun "$home/source/bin/elanous.mjs" "$@"
LAUNCH
    chmod 755 "$home/.local/share/elanous/bin/elanous"
    probe
    fingerprint > "$stamp"
    echo 'SPOT-PREWARM prepared'
    ;;
  verify)
    test -s "$stamp" || exit 1
    test "$(cat "$stamp")" = "$(fingerprint)" || exit 1
    git -C "$repo" diff --quiet HEAD -- || exit 1
    probe
    echo 'SPOT-PREWARM verified'
    ;;
  *) exit 2 ;;
esac
