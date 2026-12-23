#!/bin/bash
# A rented worker builds its own copy of the repository from what it took out of the bucket at boot (SPOT-SOURCE-FROM-BUCKET), so it needs
# no GitHub login (SPOT-SOURCE-FROM-HQ) and HQ sends it nothing. No source there = the worker fails here and says why; HQ never pushes it.
#   spot-source.sh <host> <mirror path under the worker's home> <seed repo there> <HQ repo> <origin URL>
# The worker keeps the GitHub URL in every checkout. Its git reads that URL from the local mirror; a push still names GitHub.
set -u
host=${1:?host}; mirror=${2:?mirror}; hq=${4:?HQ repo}; origin=${5:?origin}
die() { echo "source: $*" >&2; exit 1; }
mirror=${mirror#\~/}
[[ $mirror =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ && $mirror != *..* ]] || die "bad path: $mirror"
[[ $origin =~ ^https://[A-Za-z0-9./_-]+$ ]] || die "bad origin"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
git -C "$hq" rev-parse --verify -q 'refs/remotes/origin/main^{commit}' >/dev/null || die "HQ has no origin/main"
out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "bash -s -- $mirror $origin" <<'REMOTE'
set -e
m=$HOME/$1; o=$2; src=${ELANOUS_SOURCE_DIR:-/var/lib/elanous-source}
say() { echo "why $*"; exit 1; }
[ ! -e "$m" ] || [ "$(git --git-dir="$m" rev-parse --is-bare-repository 2>/dev/null)" = true ] || say "$m is something else"
whole() { git --git-dir="$m" rev-parse -q --verify 'refs/heads/main^{commit}' >/dev/null 2>&1 && [ "$(git --git-dir="$m" rev-parse --is-shallow-repository)" = false ]; }
if [ -s "$src/main" ]; then
  # A mirror from the image can be shallow, and a partial clone of a shallow mirror starts git inside git until the memory is gone (12-23).
  # So the mirror is new and whole; what the image had is thrown away.
  # An image can leave the folder as a link to a disk this machine does not have; mkdir stops there with «File exists» (12-23, two workers).
  up=$(dirname "$m"); [ -e "$up" ] || [ ! -L "$up" ] || rm "$up"
  main=$(cat "$src/main"); rm -rf "$m.new"; mkdir -p "$up"; git init -q --bare -b main "$m.new"
  for part in 0 1; do
    [ -s "$src/$part.bundle" ] || continue
    git --git-dir="$m.new" fetch -q "$src/$part.bundle" '+refs/elanous/*:refs/seed/*' || say "part $part is not a whole history"
  done
  git --git-dir="$m.new" update-ref refs/heads/main "$main" 2>/dev/null || say "the source does not hold $main"
  git --git-dir="$m.new" for-each-ref --format='delete %(refname)' refs/seed | git --git-dir="$m.new" update-ref --stdin
  git --git-dir="$m.new" rev-list --count refs/heads/main >/dev/null 2>&1 || say "the history is not whole"
  rm -rf "$m"; mv "$m.new" "$m"; rm -f "$src"/*.bundle "$src/main"
elif ! whole; then
  say "no source came from the bucket: $(cat "$src/failed" 2>/dev/null || echo "$src is empty")"
fi
git config --global --replace-all "url.$m.insteadOf" "$o"
git config --global --replace-all "url.$o.pushInsteadOf" "$o"
echo "main $(git ls-remote "$o" refs/heads/main | cut -f1)"
REMOTE
) || die "$(sed -n 's/^why //p' <<<"$out" | tail -1 | grep . || echo "the mirror could not be made on $host")"
sha=$(sed -n 's/^main //p' <<<"$out")
[[ $sha =~ ^[a-f0-9]{40}$ ]] || die "$host does not read $origin from its mirror"
git -C "$hq" merge-base --is-ancestor "$sha" refs/remotes/origin/main 2>/dev/null || die "the mirror on $host holds $sha, which is not on main"
printf '{"main":"%s"}\n' "$sha"
