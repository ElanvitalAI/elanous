#!/bin/bash
# HQ puts the repository into the private bucket; a new worker takes it from there (SPOT-SOURCE-FROM-BUCKET). HQ never sends it itself:
# on 12-23 one 400 MB push to a new worker slowed every other spot from 1.2 s to 15 s, because they share one relay.
#   spot-source-bundle.sh <HQ repo> <bucket> <region> <new full bundle after h> <keep days> <signed for s>
#   → {"main":sha,"parts":[{"url","sha256"}]} — a full history, then what landed since. The URLs are secrets: never print them elsewhere.
# A launch has 8 min, so it never makes or waits for the full history: that is `refresh`, on its own. Without one the launch is refused.
set -u -o pipefail
# The whole run ends in time, whatever inside it hangs: a launch before its own limit, `refresh` before another may take its lock.
cap=150; [[ ${7:-} != refresh ]] || cap=660
if [[ -z ${ELN_BUNDLE_CAPPED:-} ]]; then
  ELN_BUNDLE_CAPPED=1 timeout -k 5 "$cap" bash "$0" "$@"; rc=$?
  (( rc != 124 && rc != 137 )) || echo "source bundle: not done in $cap s" >&2
  exit "$rc"
fi
hq=${1:?HQ repo}; bucket=${2:?bucket}; region=${3:?region}; fullH=${4:?hours}; keepD=${5:?days}; signS=${6:?seconds}
die() { echo "source bundle: $*" >&2; exit 1; }
[[ $bucket =~ ^[a-z0-9.-]+$ && $region =~ ^[a-z0-9-]+$ && $fullH$keepD$signS =~ ^[0-9]+$ ]] || die "bad arguments"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
git() { command git -C "$hq" "$@"; }
limit=90; [[ ${7:-} != refresh ]] || limit=600
s3() { timeout "$limit" aws s3 "$@" --region "$region" --only-show-errors; }
ref=refs/elanous/spot-source.$$
main=$(git rev-parse --verify -q 'refs/remotes/origin/main^{commit}') || die "HQ has no origin/main"
[[ $(git rev-parse --is-shallow-repository) == false ]] || die "the HQ repository has no full history"
work=$(mktemp -d) || die "no temp folder"; trap 'rm -rf "$work"; [[ -z ${lock:-} ]] || rmdir "$lock" 2>/dev/null' EXIT

# Names only. A bundle carries committed files and history, never a git config or an untracked file.
bad=$(git ls-tree -r --name-only "$main" | grep -E '(^|/)(\.env(\.(local|production|development))?|\.netrc|\.npmrc|git-credentials|hosts\.yml|id_(rsa|ed25519|ecdsa)|authorized_keys|auth\.json|[^/]*\.(p12|p8|ppk))$' | head -5)
[[ -z $bad ]] || die "files that look like logins are committed: $(tr '\n' ' ' <<<"$bad")"

# «Nothing there» and «could not be read» are two answers.
list() {
  local rows; rows=$(timeout 30 aws s3api list-objects-v2 --bucket "$bucket" --prefix spot-source/ --region "$region" --query 'Contents[].[LastModified,Key]' --output text 2>&1) || { echo "source bundle: the bucket could not be read: ${rows:0:200}" >&2; return 1; }
  grep -E 'spot-source/(full|part)-' <<<"$rows" | sort -r || true
}
# put <full|part> <name> <rev args>: the object name ends in the hash of the file
put() {
  local kind=$1 name=$2 file=$work/$1.bundle sum; shift 2
  git update-ref "$ref/$main" "$main" && git bundle create -q "$file" "$ref/$main" "$@" || { git update-ref -d "$ref/$main"; return 1; }
  git update-ref -d "$ref/$main"
  sum=$(shasum -a 256 "$file" | cut -d' ' -f1); key=spot-source/$kind-$name-$sum.bundle
  s3 cp "$file" "s3://$bucket/$key" --sse AES256 >&2
}
full() { put full "$main" || return 1
  # Old ones go when a new one is there.
  local cut rows; cut=$(( $(date +%s) - keepD * 86400 )); cut=$(date -u -r "$cut" +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d "@$cut" +%Y-%m-%dT%H:%M:%S)
  rows=$(list) || return 1
  while read -r at old; do [[ -z $old || $at > $cut ]] || s3 rm "s3://$bucket/$old" >&2 || echo "source bundle: $old could not be removed" >&2; done <<<"$rows"; }

if [[ ${7:-} == refresh ]]; then
  # One maker at a time. A lock older than the upload limit belongs to a process that is gone.
  lock=${TMPDIR:-/tmp}/elanous-spot-source.$bucket.lock; find "$lock" -maxdepth 0 -mmin +12 -exec rmdir {} \; 2>/dev/null
  mkdir "$lock" 2>/dev/null || { lock=; echo "source bundle: another one is being made" >&2; exit; }
  full || die "the full bundle could not be made or uploaded"; exit
fi
args=("${@:1:6}"); base=; last=${TMPDIR:-/tmp}/elanous-spot-source.$bucket.last
refresh() { ELN_BUNDLE_CAPPED= nohup bash "$0" "${args[@]}" refresh >"$last" 2>&1 </dev/null & }
rows=$(list) || exit 1
while read -r at k; do
  [[ $k =~ ^spot-source/full-([a-f0-9]{40})-[a-f0-9]{64}\.bundle$ ]] && git merge-base --is-ancestor "${BASH_REMATCH[1]}" "$main" 2>/dev/null && { base=${BASH_REMATCH[1]}; fullKey=$k; fullAt=$at; break; }
done <<<"$rows"
[[ -n $base ]] || { said=$(tail -n 1 "$last" 2>/dev/null); refresh; die "no full history in the bucket yet; one is being made for the next launch${said:+ (the last try said: ${said:0:160})}"; }
from=$(( $(date +%s) - fullH * 3600 )); from=$(date -u -r "$from" +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -u -d "@$from" +%Y-%m-%dT%H:%M:%S)
# An old one still serves this worker; the next worker gets the new one.
[[ $fullAt > $from ]] || refresh
keys=("$fullKey")
if [[ $base != "$main" ]]; then
  made() { key=$(awk -v p="spot-source/part-$base-$main-" 'index($2, p) == 1 {print $2; exit}' <<<"$rows"); [[ -n $key ]]; }
  if ! made; then
    # The machines of one round start together: the first makes the part, the others take it (12-23: four of 3 MB for one commit).
    turn=${TMPDIR:-/tmp}/elanous-spot-source.$bucket.part; find "$turn" -maxdepth 0 -mmin +3 -exec rmdir {} \; 2>/dev/null
    # why: another machine of this round is making the part; after a minute this one makes its own
    for _ in $(seq 60); do mkdir "$turn" 2>/dev/null && { lock=$turn; break; }; sleep 1; done
    rows=$(list) || exit 1
    made || put part "$base-$main" "^$base" || die "the newest commits could not be uploaded"
    [[ -z ${lock:-} ]] || { rmdir "$lock" 2>/dev/null; lock=; }
  fi
  keys+=("$key")
fi
for k in "${keys[@]}"; do
  url=$(timeout 30 aws s3 presign "s3://$bucket/$k" --expires-in "$signS" --region "$region" 2>/dev/null) || die "presign failed"
  sum=${k##*-}; jq -nc --arg u "$url" --arg s "${sum%.bundle}" '{url:$u,sha256:$s}'
done | jq -sc --arg m "$main" '{main:$m,parts:.}'
