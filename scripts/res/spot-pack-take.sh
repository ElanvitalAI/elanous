# Runs on a new worker as its user: <pack> <commit> <source checkout>. A half taken pack never counts as installed.
set -u -o pipefail
P=$1 want=$2 s=$HOME/$3 ST=$HOME/.elanous/spot/pack; cd "$HOME/.local/share/elanous" || exit 1
no() { rm -rf versions/.pack-* "$P" "$HOME/.elanous/spot/pack-modules"; echo "failed $*" > "$ST"; exit; }
rm -rf versions/.pack-*; t=versions/.pack-$$; mkdir -p "$t"
zstd -dcq "$P" 2>/dev/null | tar -xf - -C "$t" 2>/dev/null || no "it could not be unpacked"
v=$(sed -n 's/^version=//p' "$t/meta")
[ "$(sed -n 's/^commit=//p' "$t/meta")" = "$want" ] && [ -n "$v" ] && [ -d "$t/$v/node_modules/elanous" ] || no "it is for another version"
# The Bun our servers are set to (server-bun.yaml of this very version), by the hash of its file.
set_bun() { awk -v m="linux-$([ "$(uname -m)" = x86_64 ] && echo x64 || echo arm64)" '$1=="version:" {v=$2":"} v && $1==v {f=1; next} f && $1==m":" {print $2; exit}' "$1/graphs/policies/server-bun.yaml" 2>/dev/null; }
is_set_bun() { [ -n "$(set_bun "$1")" ] && [ "$(sha256sum "$2" 2>/dev/null | cut -d' ' -f1)" = "$(set_bun "$1")" ]; }
is_set_bun "$t/$v/node_modules/elanous" "$t/bun" || no "its Bun ($("$t/bun" --version 2>/dev/null || echo none)) is not the one our servers are set to"
# The source checkout may not be here yet. Its modules wait beside it, and HQ puts them in once the checkout stands at this commit.
M=$HOME/.elanous/spot/pack-modules; rm -rf "$M"; mkdir -p "$M/apps/pwa" && mv "$t/node_modules" "$M/node_modules" || no "it holds no modules"
[ ! -d "$t/apps/pwa/node_modules" ] || mv "$t/apps/pwa/node_modules" "$M/apps/pwa/node_modules" || no "the modules could not be kept"
[ ! -f "$t/bwrap" ] || mv -f "$t/bwrap" "$HOME/.elanous/spot/bwrap"
[ ! -d "$t/node-gyp" ] || { mkdir -p "$HOME/.cache/node-gyp" && cp -R "$t/node-gyp/." "$HOME/.cache/node-gyp/"; } || no "the Node headers could not be put in place"
b=$HOME/.bun/bin/bun
if ! cmp -s "$t/bun" "$b"; then mkdir -p "${b%/*}" && cp "$t/bun" "$b.new" && mv -f "$b.new" "$b" || no "its Bun could not be put in place"; fi
# The type check takes the small checker only where this version is kept beside the others too (server-bun.yaml `check`). 12-29: 11 of 24
# servers had the right Bun as their live one alone, and their whole-program check took 25 GB instead of 4.
k=${b%/bin/bun}-$("$b" --version)/bun
if ! cmp -s "$b" "$k"; then mkdir -p "${k%/*}" && cp "$b" "$k.new" && mv -f "$k.new" "$k" || no "its Bun could not be kept for the type check"; fi
[ -d "versions/$v" ] || mv "$t/$v" "versions/$v" || no "the version could not be put in place"
old=$(readlink current)
python3 - "$t/install.json" "$s" "$old" <<'PY' || no "the install record could not be written"
import json, os, sys, time
r = json.load(open(sys.argv[1])); r.update(source=sys.argv[2], previous=sys.argv[3], installedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
json.dump(r, open('.install.json', 'w'), indent=2); os.replace('.install.json', 'install.json')
PY
ln -sfn "versions/$v" .current && mv -T .current current || no "the version could not be switched on"
rm -rf "$t" "$P"; echo "ok $want" > "$ST"
