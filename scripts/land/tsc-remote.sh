#!/usr/bin/env bash
# Shipped by src/land-graph/land-checks-remote.ts and run via ssh host bash -s.
set -uo pipefail
PR=$1 HEAD=$2 MAIN=$3 BUNDLE=${4:--}
export PATH="$HOME/.local/share/elanous/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
SRC=
if [ -n "${ELN_LAND_SRC_DIRS:-}" ]; then
  IFS=: read -r -a candidates <<< "$ELN_LAND_SRC_DIRS"
  for candidate in "${candidates[@]}"; do
    [ -n "$candidate" ] && [ -d "$HOME/$candidate" ] && { SRC="$HOME/$candidate"; break; }
  done
fi
[ -n "$SRC" ] || { [ "$BUNDLE" = - ] || rm -f -- "$BUNDLE"; echo "TSC_PREFLIGHT result=unmeasured reason=no-source-tree:${ELN_LAND_SRC_DIRS:-}"; exit 2; }
C=$HOME/.cache/op-enqueue-tsc; mkdir -p "$C"
WT=$C/wt-$PR-${HEAD:0:12}-${MAIN:0:12}-$$; BT=$C/base-wt-${MAIN:0:12}-$$; TMP=$C/tmp-$$
mkdir -p "$TMP"
# On a partial clone `git cat-file -e` of a commit that is not here walks every pack (12-22 msb1: 6+ min of a full core for each PR,
# eight at once). This answers at once and never fetches.
has_commit(){ [ "$(git rev-list --missing=print --no-walk "$1" 2>/dev/null)" = "$(printf %s "$1" | tr A-F a-f)" ]; } # git answers in lower case
unm(){ echo "TSC_PREFLIGHT result=unmeasured reason=$* src=$SRC"; exit 2; }
command -v discard >/dev/null 2>&1 || discard(){ rm -rf -- "$@"; } # sent ahead of this script (discard.sh); alone, it deletes here
cleanup(){ discard "$WT" "$BT" "$TMP"; [ "$BUNDLE" != - ] && rm -f "$BUNDLE"; git -C "$SRC" worktree prune >/dev/null 2>&1; }
trap cleanup EXIT
cd "$SRC" || unm "no-source-tree:$SRC"
# mirror-fresh (12-04 07:5x · gcp3/gcp4 mirror had no sync job, main 2 days old): when origin is a local mirror, pull main into it
# from the mirror's own upstream first, so the host judges on today's main (the bundle also carries main · belt and braces).
MIR=$(git remote get-url origin 2>/dev/null); [ -d "$MIR" ] && timeout 120 git -C "$MIR" fetch -q origin "+refs/heads/main:refs/heads/main" 2>/dev/null || true
git fetch -q origin main 2>/dev/null || true
# The bundle carries the PR head AND the land's main (a host's origin can be a lagging mirror) — import it before judging.
if [ "$BUNDLE" != - ] && { ! has_commit "$MAIN" || ! has_commit "$HEAD"; }; then
  # unbundle only adds the objects. A fetch then checks them against every pack of a partial clone (12-22 msb1: 5+ min each, 0 s here).
  git bundle unbundle "$BUNDLE" >/dev/null 2>&1; has_commit "$MAIN" && has_commit "$HEAD" ||
  git fetch -q "$BUNDLE" "+refs/land-checks/*:refs/land-checks/*" 2>/dev/null || git fetch -q "$BUNDLE" 2>/dev/null || true
fi
has_commit "$MAIN" || unm "main-missing:${MAIN:0:12}"
if ! has_commit "$HEAD"; then
  git fetch -q origin "pull/$PR/head" 2>/dev/null
  has_commit "$HEAD" || unm "head-missing:${HEAD:0:12}"
fi
git worktree add -q --detach "$WT" "$MAIN" >/dev/null 2>&1 || unm worktree-add-failed
cd "$WT" || unm worktree-cd
if ! git -c user.name=op-preflight -c user.email=op-preflight@localhost merge -q --no-ff --no-edit "$HEAD" >"$TMP/merge.log" 2>&1; then
  echo "TSC_PREFLIGHT result=conflict src=$SRC main=$MAIN head=$HEAD files=$(git diff --name-only --diff-filter=U | tr '\n' ',' | cut -c1-300)"; exit 3
fi
INTEG=$(git rev-parse HEAD)
bun install --frozen-lockfile >"$TMP/install.log" 2>&1 || { tail -5 "$TMP/install.log" | sed 's/^/TSC_INSTALL /'; unm root-install-failed; }
if [ -f apps/pwa/package.json ]; then (cd apps/pwa && bun install --frozen-lockfile) >>"$TMP/install.log" 2>&1 || unm pwa-install-failed; fi
test -f node_modules/typescript/package.json || unm typescript-missing
node -e 'require("node-pty").spawn("/bin/sh",["-c","exit 0"]).onExit(e=>process.exit(e.signal ? 1 : e.exitCode))' || unm node-pty-spawn
# Fast train checks share this exact merged worktree and the placement door's slot.
# gates = the same without the types: a full type check needs three times the memory, and its missing slot took the other three with it.
if [ "${5:-}" = fast ] || [ "${5:-}" = gates ]; then
  # A package the lockfile pins that this host's fresh install left out = host defect, not the PR (12-21: TMPDIR on another
  # filesystem made bun silently drop the optional native node-pty → build-smoke «Could not resolve» RED on two hosts only,
  # GREEN elsewhere). Say unmeasured so the land tries the next host instead of judging the PR red.
  host_missing(){
    local raw pkg
    raw=$(grep -oE "(Could not resolve: \"|Cannot find (module|package) ')[^./\"'][^\"']*" "$TMP/fast.log" | sed -E "s/^(Could not resolve: \"|Cannot find (module|package) ')//" | sort -u)
    for pkg in $raw; do
      pkg=$(printf '%s' "$pkg" | sed -E 's#^((@[^/]+/)?[^/]+).*#\1#')
      grep -qF "\"$pkg\": [\"$pkg@" bun.lock 2>/dev/null && [ ! -e "node_modules/$pkg/package.json" ] && { echo "$pkg"; return 0; }
    done
    return 1
  }
  fail_fast(){
    if missing=$(host_missing); then tail -5 "$TMP/fast.log" | sed 's/^/TSC_HOSTENV /'; unm "host-install-incomplete:$missing"; fi
    echo "TSC_ERR fast check failed: $1"
    tail -20 "$TMP/fast.log"  | sed 's/^/TSC_ERR /'
    echo "TSC_PREFLIGHT result=failed reason=$1 src=$SRC main=$MAIN head=$HEAD"; exit 1
  }
  # TSC-FOCUSED-MAIN-BASELINE (MAIN-RED-NO-STALL · 대표 12-21 «판정 = main 대비 새 실패만»): a focused failure main already has is not this
  # PR's. 12-21 11:00Z #49168·#49250 parked «Infrastructure retry exhausted» on the RED main's own ci-isolation test. The same test files
  # run on bare $MAIN (the merged tree's node_modules linked · same bun.lock only); only names main does not share fail. An unreadable or
  # incomplete main run keeps the failure (never a guessed pass).
  focused_vs_main(){
    local rc=$? base="$BT-focused" base_rc=0
    [ "$rc" = 1 ] && [ -s "$TMP/focused.list" ] || return 1
    cp "$TMP/fast.log" "$TMP/focused.log"
    git -C "$SRC" worktree add -q --detach "$base" "$MAIN" >/dev/null 2>&1 || return 1
    local tests=()
    while IFS= read -r t || [ -n "$t" ]; do [ -n "$t" ] && [ -f "$base/$t" ] && tests+=("$t"); done <"$TMP/focused.list"
    if [ "${#tests[@]}" -gt 0 ] && cmp -s bun.lock "$base/bun.lock"; then
      printf '%s\n' "${tests[@]}" >"$TMP/focused-main.list"
      ln -s "$WT/node_modules" "$base/node_modules"
      (cd "$base" && bun test --reporter=junit --reporter-outfile="$TMP/focused-main.xml" "${tests[@]}") >"$TMP/focused-main.log" 2>&1 || base_rc=$?
    fi
    discard "$base"; git -C "$SRC" worktree prune >/dev/null 2>&1
    [ "$base_rc" -le 1 ] || return 1
    # by file and test name, from the junit files bun writes at the end of its own run: a run that was cut on either side has none
    bun scripts/land/compare-failures.ts "$TMP/focused" "$TMP/focused-main" >"$TMP/focused.compare" ||
      { sed -nE 's/^(NEW|UNKNOWN) /TSC_ERR FOCUSED_\1 /p' "$TMP/focused.compare"; return 1; }
    echo "TSC_NOTE focused preexisting-only: $(grep -c '^PREEXISTING ' "$TMP/focused.compare") failure(s) also on main ${MAIN:0:12}"
  }
  git diff --name-only -z --no-renames "$MAIN" "$INTEG" >"$TMP/files" || unm diff
  FOCUSED_LIST="$TMP/focused.list" FOCUSED_XML="$TMP/focused.xml" bun -e '
    import { focusedTests } from "./src/kit/smart-merge/repair-lane.ts";
    const files = (await Bun.stdin.text()).split("\0").filter(Boolean);
    const tests = focusedTests(process.cwd(), files).map(t => "./" + t);
    await Bun.write(process.env.FOCUSED_LIST, tests.map(t => t.slice(2)).join("\n"));
    if (tests.length) process.exit(Bun.spawnSync(["bun","test","--reporter=junit","--reporter-outfile="+process.env.FOCUSED_XML,...tests], {stdout:"inherit",stderr:"inherit"}).exitCode ?? 137);
  ' <"$TMP/files" >"$TMP/fast.log" 2>&1 || focused_vs_main || fail_fast focused
  bun build src/index.ts --target=bun --external ffmpeg-static --outdir "$TMP/smoke" >"$TMP/fast.log" 2>&1 || fail_fast build-smoke
  if [ "$5" = fast ]; then
    bun scripts/land/tsc-radius.ts check --main "$MAIN" --head "$HEAD" --src "$SRC" >"$TMP/radius.log" 2>&1 ||
      { rc=$?; cat "$TMP/radius.log"; exit "$rc"; }
    grep -q '^TSC_PREFLIGHT result=passed ' "$TMP/radius.log" || unm missing-radius
  fi
  # Compare only named ratchet failures after the other checks passed.
  if ! bun test scripts/ratchets/always-ratchets.test.ts test/rules-contract.test.ts >"$TMP/fast.log" 2>&1; then
    grep '^(fail) ' "$TMP/fast.log" | sed 's/^/TSC_ERR RATCHET_TEST /'
    grep -Eq '^ [1-9][0-9]* error' "$TMP/fast.log" && echo 'TSC_ERR RATCHET_INCOMPLETE'
    fail_fast fast-ratchets
  fi
  echo "TSC_PREFLIGHT result=passed fast=complete types=$([ "$5" = fast ] && echo checked || echo not-asked) src=$SRC main=$MAIN head=$HEAD"; exit 0
fi
# TSC-RADIUS (대표 12-04 01:34): the merged tree carries the radius check — affected roots (or skip / whole program), head first, base
# result per (main · program) cached once per host, every tsc under this host's slot ledger (graphs/policies/tsc-radius.yaml).
# A main without it (older trees) falls through to the whole-program path below.
if [ -f scripts/land/tsc-radius.ts ] && [ -f graphs/policies/tsc-radius.yaml ]; then
  bun scripts/land/tsc-radius.ts check --main "$MAIN" --head "$HEAD" --src "$SRC" | awk -v src="$SRC" '/^TSC_PREFLIGHT / && $0 !~ /(^|[[:space:]])src=/ { $0 = $0 " src=" src } { print }'; exit $?
fi

norm(){  # ci-typecheck-main-delta.sh 와 같은 awk(줄·열 drift 만 무시)
  awk '
    function flush() { if (active) { sub(/\([0-9]+,[0-9]+\): error TS/, ": error TS", block); print block } active = 0; block = "" }
    /^[^[:space:]].*: error TS[0-9]+:/ { flush(); block = $0; active = 1; next }
    active && /^[[:space:]]+/ { sub(/^[[:space:]]+/, ""); block = block " | " $0; next }
    { flush() }
    END { flush() }' "$1" | LC_ALL=C sort
}
run_tsc(){  # $1 tree $2 log → rc 0/1/2 (그 밖은 미측정)
  # The integration tree may predate radius; use the host checkout's current
  # slot runner, not the old optional heavy-slot ledger. Never run unaccounted.
  local rc runner="$SRC/scripts/land/tsc-radius.ts"
  if [ ! -f "$runner" ] || [ ! -f "$SRC/graphs/policies/tsc-radius.yaml" ]; then
    echo 'TSC_SLOT refused reason=host-slot-runner-unavailable' >"$2"; echo 75; return
  fi
  if (cd "$1" && NODE_OPTIONS='--max-old-space-size=12288' bun "$runner" slot --kind land-full --owner "land-legacy:$PR" -- bunx tsc --noEmit --pretty false) >"$2" 2>&1; then rc=0; else rc=$?; fi
  echo $rc
}

BD=$C/base-$MAIN.diag
if [ -s "$BD.ok" ] && [ -f "$BD" ]; then BASE_CACHE=hit; else
  BASE_CACHE=miss
  git -C "$SRC" worktree add -q --detach "$BT" "$MAIN" >/dev/null 2>&1 || unm base-worktree-add-failed
  dep=$(git diff --name-only "$MAIN" "$INTEG" | awk '/(^|\/)(package\.json|bun\.lock(\.b)?|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bunfig\.toml)$/')
  if [ -n "$dep" ]; then (cd "$BT" && bun install --frozen-lockfile) >>"$TMP/install.log" 2>&1 || unm base-install-failed
  else ln -s "$WT/node_modules" "$BT/node_modules" || unm base-link-failed; fi
  brc=$(run_tsc "$BT" "$TMP/base.log")
  case $brc in 0|1|2) ;; *) unm "base-tsc-rc-$brc";; esac
  norm "$TMP/base.log" > "$BD.$$" && mv "$BD.$$" "$BD" && echo "rc=$brc" > "$BD.ok"
fi
hrc=$(run_tsc "$WT" "$TMP/head.log")
case $hrc in 0|1|2) ;; *) tail -5 "$TMP/head.log" | sed 's/^/TSC_ERR /'; unm "head-tsc-rc-$hrc";; esac
norm "$TMP/head.log" > "$TMP/head.diag"
LC_ALL=C comm -13 "$BD" "$TMP/head.diag" > "$TMP/new.diag"
n=$(wc -l < "$TMP/new.diag" | tr -d ' ')
if [ "$n" != 0 ]; then
  # 원문(줄·열 포함)을 되살린다: head.log 각 진단 첫 줄의 정규화 키가 new 에 있으면 원문 출력
  awk 'NR==FNR { want[$0]=1; next }
       function flush() { if (active) { k=block; sub(/\([0-9]+,[0-9]+\): error TS/, ": error TS", k); if (k in want) print "TSC_ERR " first } active=0; block=""; first="" }
       /^[^[:space:]].*: error TS[0-9]+:/ { flush(); block=$0; first=$0; active=1; next }
       active && /^[[:space:]]+/ { s=$0; sub(/^[[:space:]]+/, "", s); block=block " | " s; next }
       { flush() } END { flush() }' "$TMP/new.diag" "$TMP/head.log" | head -30
  echo "TSC_PREFLIGHT result=failed src=$SRC main=$MAIN head=$HEAD integ=$INTEG new_errors=$n head_rc=$hrc baseCache=$BASE_CACHE"; exit 1
fi
echo "TSC_PREFLIGHT result=passed src=$SRC main=$MAIN head=$HEAD integ=$INTEG new_errors=0 head_rc=$hrc baseCache=$BASE_CACHE"; exit 0
