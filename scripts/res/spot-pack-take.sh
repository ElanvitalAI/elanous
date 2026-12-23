# Runs on a new worker as its user: <pack> <commit> <source checkout>. A half taken pack never counts as installed.
set -u -o pipefail
P=$1 want=$2 s=$HOME/$3 ST=$HOME/.elanous/spot/pack; cd "$HOME/.local/share/elanous" || exit 1
no() { rm -rf versions/.pack-* "$P" "$HOME/.elanous/spot/pack-modules"; echo "failed $*" > "$ST"; exit; }
rm -rf versions/.pack-*; t=versions/.pack-$$; mkdir -p "$t"
zstd -dcq "$P" 2>/dev/null | tar -xf - -C "$t" 2>/dev/null || no "it could not be unpacked"
v=$(sed -n 's/^version=//p' "$t/meta")
[ "$(sed -n 's/^commit=//p' "$t/meta")" = "$want" ] && [ -n "$v" ] && [ -d "$t/$v/node_modules/elanous" ] || no "it is for another version"
# The source checkout may not be here yet. Its modules wait beside it, and HQ puts them in once the checkout stands at this commit.
M=$HOME/.elanous/spot/pack-modules; rm -rf "$M"; mkdir -p "$M/apps/pwa" && mv "$t/node_modules" "$M/node_modules" || no "it holds no modules"
[ ! -d "$t/apps/pwa/node_modules" ] || mv "$t/apps/pwa/node_modules" "$M/apps/pwa/node_modules" || no "the modules could not be kept"
[ -d "versions/$v" ] || mv "$t/$v" "versions/$v" || no "the version could not be put in place"
old=$(readlink current)
python3 - "$t/install.json" "$s" "$old" <<'PY' || no "the install record could not be written"
import json, os, sys, time
r = json.load(open(sys.argv[1])); r.update(source=sys.argv[2], previous=sys.argv[3], installedAt=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
json.dump(r, open('.install.json', 'w'), indent=2); os.replace('.install.json', 'install.json')
PY
ln -sfn "versions/$v" .current && mv -T .current current || no "the version could not be switched on"
rm -rf "$t" "$P"; echo "ok $want" > "$ST"
