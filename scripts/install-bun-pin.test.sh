#!/usr/bin/env bash
# Exercise the real bootstrap through the executable selection boundary without network or apt.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
tmp=$(mktemp -d "${TMPDIR:-/tmp}/install-bun-pin.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/tools"
for cmd in bash dirname mkdir rm cat chmod mktemp tr unzip tar gzip grep sed awk uname id df; do
  p=$(command -v "$cmd" || true); [ -z "$p" ] || ln -s "$p" "$tmp/tools/$cmd"
done
# Stop immediately after the real selection boundary, exposing what the wrapper receives.
sed '/^SCRIPT_DIR=/i printf "SELECTED=%s\\n" "$BUN_EXEC"; exit 0' "$root/scripts/install.sh" > "$tmp/install-template"
cat > "$tmp/tools/curl" <<'STUB'
#!/bin/bash
cat <<'INSTALL'
printf '%s\n' "$*" >> "$HOME/install-args"
mkdir -p "$HOME/.bun/bin"
cp "$FAKE_BUN" "$HOME/.bun/bin/bun"
sed -i "s/FAKE_VERSION/FAKE_INSTALLED_VERSION/" "$HOME/.bun/bin/bun"
INSTALL
STUB
chmod +x "$tmp/tools/curl"
cat > "$tmp/fake-bun" <<'STUB'
#!/bin/bash
case "${1:-}" in
  --version) echo "${FAKE_VERSION:-1.4.2}" ;;
  -e) printf '%s' "$0" ;;
esac
STUB
chmod +x "$tmp/fake-bun"
# cp is needed only by the stubbed installer.
ln -s "$(command -v cp)" "$tmp/tools/cp"
pin=$(cat "$root/.bun-version")
for scenario in missing mismatch matching unpinned; do
  dir="$tmp/$scenario"; mkdir -p "$dir/scripts" "$dir/home" "$dir/path"
  cp "$tmp/install-template" "$dir/scripts/install.sh"
  [ "$scenario" = unpinned ] || printf '%s\n' "$pin" > "$dir/.bun-version"
  case "$scenario" in mismatch|matching|unpinned) cp "$tmp/fake-bun" "$dir/path/bun";; esac
  version=$pin; [ "$scenario" != mismatch ] || version=0.0.1
  HOME="$dir/home" BUN_INSTALL="$dir/home/.bun" FAKE_BUN="$tmp/fake-bun" FAKE_VERSION="$version" PATH="$dir/path:$tmp/tools" /bin/bash "$dir/scripts/install.sh" --yes --no-install-deps --no-modify-path > "$dir/out" 2> "$dir/err" || { cat "$dir/err"; exit 1; }
  case "$scenario" in
    missing|mismatch)
      grep -Fx "bun-v$pin" "$dir/home/install-args" >/dev/null || { echo "FAIL $scenario: pin not passed"; exit 1; }
      grep -Fx "SELECTED=$dir/home/.bun/bin/bun" "$dir/out" >/dev/null || { echo "FAIL $scenario: wrong executable"; exit 1; } ;;
    *) [ ! -e "$dir/home/install-args" ] || { echo "FAIL $scenario: unexpected install"; exit 1; } ;;
  esac
  if [ "$scenario" = mismatch ]; then
    [ "$(grep -ci 'warning.*bun\|bun.*warning' "$dir/err" || true)" = 1 ] || { echo 'FAIL mismatch: expected one warning'; exit 1; }
  fi
  echo "PASS $scenario"
done
