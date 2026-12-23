# Runs on the server that makes the pack (spot-pack.sh sends it over ssh, after the list of secret kinds in $pats).
# <commit> <source checkout> → «made <sha256> <bytes>», or «why <reason>».
set -u -o pipefail
want=$1 here=$HOME/.local/share/elanous out=$HOME/.elanous/spot-pack.tar.zst; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
say() { rm -f "$out"; echo "why $*"; exit 1; }
v=$(readlink "$here/current"); v=${v#versions/}
[[ $v =~ ^[0-9A-Za-z.]+(-[0-9A-Za-z.]+)*-${want:0:12}$ && -d $here/versions/$v ]] || say "its installed version is ${v:-unknown}, not ${want:0:12}"
at() { [ "$(git -C "$1" rev-parse HEAD 2>/dev/null)" = "$want" ] && [ -d "$1/node_modules" ]; }
s=$HOME/$2; at "$s" || s=$(sed -n 's/.*"source": *"\([^"]*\)".*/\1/p' "$here/install.json"); at "$s" || say "no source checkout at ${want:0:12} with its modules"
mods=(node_modules); [ ! -d "$s/apps/pwa/node_modules" ] || mods+=(apps/pwa/node_modules)
trees=("$here/versions/$v"); for m in "${mods[@]}"; do trees+=("$s/$m"); done
named=$(find "${trees[@]}" -type f -regextype posix-extended -regex '.*/(\.env(\.(local|production|development))?|\.netrc|\.npmrc|git-credentials|hosts\.yml|id_(rsa|ed25519|ecdsa)|authorized_keys|auth\.json|credentials\.json|[^/]*\.(p12|p8|ppk))' -print -quit)
[ -z "$named" ] || say "a file named like a login: ${named#"$HOME"/}"
out_of=$(find "${trees[@]}" -type l -lname '/*' -print -quit); [ -z "$out_of" ] || say "a link leaves the tree: ${out_of#"$HOME"/}"
# Text that looks like a secret. Committed files hold made-up ones for tests: a hit counts when the file is not what main holds.
# Published packages hold examples too; those trees are checked by name, above.
app=$here/versions/$v/node_modules/elanous; [ -d "$app" ] || say "the installed version has no program"
printf '%s\n' "$pats" > "$tmp/pats"
{ grep -rlE -f "$tmp/pats" "$app"; rc=$?; [ $rc -le 1 ] || echo '?'; } > "$tmp/hits"
grep -qx '?' "$tmp/hits" && say "the search for secrets did not finish"
while IFS= read -r f; do
  [ "$(git -C "$s" rev-parse -q --verify "$want:${f#"$app"/}")" = "$(git -C "$s" hash-object --no-filters "$f")" ] || say "text like a secret in a file that is not in the source: ${f#"$app"/}"
done < "$tmp/hits"
printf 'commit=%s\nversion=%s\n' "$want" "$v" > "$tmp/meta"; cp "$here/install.json" "$tmp/install.json"
tar -cf - -C "$tmp" meta install.json -C "$here/versions" "$v" -C "$s" "${mods[@]}" | zstd -q -3 -T0 -f -o "$out" || say "it could not be packed"
at "$s" || say "the source checkout moved while it was packed"
echo "made $(sha256sum "$out" | cut -d' ' -f1) $(stat -c %s "$out")"
