#!/usr/bin/env bash
set -euo pipefail
# Run in an isolated HOME/TMPDIR; ZIG must point to the pinned executable.
# Every failure prints one `BUILD_FAIL stage=<stage>` line; a success prints one `BUILD_RECORD` line
# (pinned revision · artifact sha256 · VERSION) before the ABI smoke, so a run log is its own record.
revision=573c4a21e02311ae87844af26b6a7a179f82858e
version=1.0.2
# Upstream repository; the E4 test points it at an unreadable path to inject a source-read failure.
source=${GHOSTTY_SOURCE:-https://github.com/ghostty-org/ghostty.git}
: "${ZIG:?set ZIG to the Zig 0.17.0 executable}"
: "${TMPDIR:?set TMPDIR to an isolated directory}"
out=${1:?usage: build.sh OUTPUT_DIRECTORY}
fail() { echo "BUILD_FAIL stage=$1 revision=$revision $2" >&2; exit 1; }
[[ $("$ZIG" version) == 0.17.0 ]] || { echo 'Zig 0.17.0 required' >&2; exit 1; }
mkdir -p "$out" 2>/dev/null || fail artifact-write "cannot create $out"
out=$(cd "$out" && pwd)
# Refuse an unwritable output before spending the compile.
probe="$out/.write-probe.$$"
{ : > "$probe" && rm -f "$probe"; } 2>/dev/null || fail artifact-write "output directory not writable: $out"
work=$(mktemp -d "$TMPDIR/libghostty.XXXXXXXX")
git clone --quiet "$source" "$work/ghostty" || fail source-read "clone failed: $source"
git -C "$work/ghostty" checkout --quiet --detach "$revision" || fail source-read "revision missing"
[[ $(git -C "$work/ghostty" rev-parse HEAD) == "$revision" ]] || fail source-read "HEAD is not the pinned revision"
(cd "$work/ghostty" && "$ZIG" build -Demit-lib-vt -Dtarget=wasm32-freestanding -Doptimize=ReleaseSmall) || fail compile "zig build failed"
{ cp "$work/ghostty/zig-out/bin/ghostty-vt.wasm" "$out/ghostty-vt.wasm" \
  && cp "$work/ghostty/LICENSE" "$out/LICENSE.ghostty" \
  && printf '%s\n' "$version" > "$out/VERSION"; } 2>/dev/null || fail artifact-write "copy into $out failed"
sha=$(shasum -a 256 "$out/ghostty-vt.wasm" | cut -d' ' -f1)
echo "BUILD_RECORD revision=$revision sha256=$sha version=$version"
node "$(dirname "$0")/smoke.mjs" "$out"
