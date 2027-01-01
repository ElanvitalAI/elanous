# Runs on the server that makes the pack (spot-pack.sh sends it over ssh, after the list of secret kinds in $pats).
# <commit> <source checkout> [reserved] → «made <sha256> <bytes>», or «why <reason>».
set -u -o pipefail
want=$1 here=$HOME/.local/share/elanous out=$HOME/.elanous/spot-pack.tar.zst; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
say() { rm -f "$out"; echo "why $*"; exit 1; }
if [ "${3:-}" = reserved ]; then
  # Kept for other work: that work goes first. The file of the pack stands for the one pack in the making; HQ removes it after the upload.
  wait_for() { echo "why this reserved server $*"; exit 1; }
  [ -z "$(find "$out" -mmin -20 2>/dev/null)" ] || wait_for "makes another pack"
  # A browser whose starter is gone is a leftover, not a test (12-29: one test tool left two after each run, and for 4 hours no arm pack was made).
  # Its helper processes (--type=) count for nothing: they live and end with it.
  ps -eo ppid=,etimes=,args= | awk '
    {
      if ($2 ~ /^[0-9]+$/) { parent=$1; age=$2; first=3 }
      else if ($1 ~ /^[0-9]+$/) { parent=0; age=$1; first=2 }
      else next
      if (age >= 3600) next
      args=$first; for (i=first+1; i<=NF; i++) args=args " " $i
      if (args ~ /[c]hrom(e|ium)|[h]eadless[-_]shell/) { if (parent != 1 && args !~ / --type=/) f=1; next }
      if (args ~ /[n]ext build|[a]pps\/pwa\/|[p]laywright|[c]hrom(e|ium)|[h]eadless[-_]shell/) f=1
    }
    END {exit !f}' && wait_for "builds or tests a page now"
  [ "$(df -Pk "$HOME" | awk 'NR==2 {print int($4/1048576)}')" -ge 10 ] || wait_for "has less than 10 GB free"
  : > "$out"; renice -n 15 $$ >/dev/null 2>&1
fi
v=$(readlink "$here/current"); v=${v#versions/}
[[ $v =~ ^[0-9A-Za-z.]+(-[0-9A-Za-z.]+)*-${want:0:12}$ && -d $here/versions/$v ]] || say "its installed version is ${v:-unknown}, not ${want:0:12}"
at() { [ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" = "$want" ] && [ -d "$1/node_modules" ]; }
s=$HOME/$2; at "$s" || s=$(sed -n 's/.*"source": *"\([^"]*\)".*/\1/p' "$here/install.json"); at "$s" || say "no source checkout at ${want:0:12} with its modules"
mods=(node_modules); [ ! -d "$s/apps/pwa/node_modules" ] || mods+=(apps/pwa/node_modules)
# What a run of the installed program wrote into its own folder is no part of it. Its link to the newest log kept a whole version without a pack (12-29).
app=$here/versions/$v/node_modules/elanous; [ -d "$app" ] || say "the installed version has no program"
logs=$app/log
trees=("$here/versions/$v"); for m in "${mods[@]}"; do trees+=("$s/$m"); done
named=$(find "${trees[@]}" -type f -regextype posix-extended -regex '.*/(\.env(\.(local|production|development))?|\.netrc|\.npmrc|git-credentials|hosts\.yml|id_(rsa|ed25519|ecdsa)|authorized_keys|auth\.json|credentials\.json|[^/]*\.(p12|p8|ppk))' -print -quit)
[ -z "$named" ] || say "a file named like a login: ${named#"$HOME"/}"
out_of=$(find "${trees[@]}" -path "$logs" -prune -o -type l -lname '/*' -print -quit); [ -z "$out_of" ] || say "a link leaves the tree: ${out_of#"$HOME"/}"
# Text that looks like a secret. Committed files hold made-up ones for tests: a hit counts when the file is not what main holds.
# Published packages hold examples too; those trees are checked by name, above.
printf '%s\n' "$pats" > "$tmp/pats"
{ grep -rlE -f "$tmp/pats" "$app"; rc=$?; [ $rc -le 1 ] || echo '?'; } > "$tmp/hits"
grep -qx '?' "$tmp/hits" && say "the search for secrets did not finish"
while IFS= read -r f; do
  [[ $f != "$logs"/* ]] || continue
  [ "$(git -C "$s" rev-parse -q --verify "$want:${f#"$app"/}")" = "$(git -C "$s" hash-object --no-filters "$f")" ] || say "text like a secret in a file that is not in the source: ${f#"$app"/}"
done < "$tmp/hits"
printf 'commit=%s\nversion=%s\n' "$want" "$v" > "$tmp/meta"; cp "$here/install.json" "$tmp/install.json"
# The Bun our servers are set to (server-bun.yaml of this very version), by the hash of its file.
set_bun() { awk -v m="linux-$([ "$(uname -m)" = x86_64 ] && echo x64 || echo arm64)" '$1=="version:" {v=$2":"} v && $1==v {f=1; next} f && $1==m":" {print $2; exit}' "$1/graphs/policies/server-bun.yaml" 2>/dev/null; }
is_set_bun() { [ -n "$(set_bun "$1")" ] && [ "$(sha256sum "$2" 2>/dev/null | cut -d' ' -f1)" = "$(set_bun "$1")" ]; }
# An older image has another Bun, on which the program ended before its first request (12-29), and on the pull road no package server is open: Bun and the sandbox come along.
B=$HOME/.bun/bin/bun; is_set_bun "$app" "$B" || say "its Bun ($("$B" --version 2>/dev/null || echo none)) is not the one our servers are set to"
cp -L "$B" "$tmp/bun" || say "its Bun could not be copied"; box=(bun)
[ ! -x /usr/bin/bwrap ] || { cp /usr/bin/bwrap "$tmp/bwrap" && box+=(bwrap); } || say "the sandbox could not be copied"
# Node's header files, which an arm package without a ready build is compiled against (12-29: every full check on an arm server of the pull road
# ended at `bun install`: the tool wanted them from nodejs.org, and that road is shut). Without them here, the pack goes as before.
nv=$(node -p process.versions.node 2>/dev/null); hd=$HOME/.cache/node-gyp/$nv
[ -z "$nv" ] || [ ! -s "$hd/include/node/node_api.h" ] || { mkdir -p "$tmp/node-gyp" && tar -cf - -C "${hd%/*}" --exclude=archs "$nv" | tar -xf - -C "$tmp/node-gyp" && box+=(node-gyp); } || say "the Node headers could not be copied"
tar -cf - --exclude="$v/node_modules/elanous/log" -C "$tmp" meta install.json "${box[@]}" -C "$here/versions" "$v" -C "$s" "${mods[@]}" | zstd -q -3 -T0 -f -o "$out" || say "it could not be packed"
at "$s" || say "the source checkout moved while it was packed"
echo "made $(sha256sum "$out" | cut -d' ' -f1) $(stat -c %s "$out")"
