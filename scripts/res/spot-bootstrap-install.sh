#!/bin/bash
# Publish these bytes as the signed /v1/spot/bootstrap bundle. stdin contains public policy only.
set -euo pipefail
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
python3 -c '
import json,sys,shlex,re
p=json.load(sys.stdin)
assert all(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+",v) for v in p["pins"].values())
for k,v in {**p["pins"],**p["install"]}.items():
    assert re.fullmatch(r"[a-z_]+",k)
    print(k+"="+shlex.quote(v))
' > "$work/policy"
source "$work/policy"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates=20261130ubuntu0.24.04.1 curl=8.5.0-2ubuntu10.17 unzip=6.0-28ubuntu4.1 git=1:2.43.0-1ubuntu7.5 nodejs=18.19.1+dfsg-6ubuntu5 npm=9.2.0~ds1-2 gh=2.45.0-1ubuntu0.3
case "$(uname -m)" in x86_64) arch=x64;; aarch64) arch=arm64;; *) exit 2;; esac
url=${bun_archive//\{version\}/$bun}; url=${url//\{arch\}/$arch}
curl -fsS --proto '=https' --max-time 120 "$url" -o "$work/bun.zip"
unzip -q "$work/bun.zip" -d "$work"
install -D -m 755 "$work/bun-linux-$arch/bun" /usr/local/bin/bun
id "$worker_user" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$worker_user"
worker_home=$(getent passwd "$worker_user" | cut -d: -f6)
runuser -u "$worker_user" -- env BUN_INSTALL="$worker_home/.bun" bun add --global "$codex_package@$codex" "$eln_package@$eln"
for bin in codex eln; do ln -sf "$worker_home/.bun/bin/$bin" "/usr/local/bin/$bin"; done
