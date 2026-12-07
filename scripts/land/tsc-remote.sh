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
unm(){ echo "TSC_PREFLIGHT result=unmeasured reason=$* src=$SRC"; exit 2; }
cleanup(){ git -C "$SRC" worktree remove --force "$WT" >/dev/null 2>&1; git -C "$SRC" worktree remove --force "$BT" >/dev/null 2>&1; rm -rf "$TMP" "$WT" "$BT"; [ "$BUNDLE" != - ] && rm -f "$BUNDLE"; git -C "$SRC" worktree prune >/dev/null 2>&1; }
trap cleanup EXIT
cd "$SRC" || unm "no-source-tree:$SRC"
# mirror-fresh (12-04 07:5x · gcp3/gcp4 mirror had no sync job, main 2 days old): when origin is a local mirror, pull main into it
# from the mirror's own upstream first, so the host judges on today's main (the bundle also carries main · belt and braces).
MIR=$(git remote get-url origin 2>/dev/null); [ -d "$MIR" ] && timeout 120 git -C "$MIR" fetch -q origin "+refs/heads/main:refs/heads/main" 2>/dev/null || true
git fetch -q origin main 2>/dev/null || true
# The bundle carries the PR head AND the land's main (a host's origin can be a lagging mirror) — import it before judging.
if [ "$BUNDLE" != - ] && { ! git cat-file -e "${MAIN}^{commit}" 2>/dev/null || ! git cat-file -e "${HEAD}^{commit}" 2>/dev/null; }; then
  git fetch -q "$BUNDLE" "+refs/land-checks/*:refs/land-checks/*" 2>/dev/null || git fetch -q "$BUNDLE" 2>/dev/null || true
fi
git cat-file -e "${MAIN}^{commit}" 2>/dev/null || unm "main-missing:${MAIN:0:12}"
if ! git cat-file -e "${HEAD}^{commit}" 2>/dev/null; then
  git cat-file -e "${HEAD}^{commit}" 2>/dev/null || git fetch -q origin "pull/$PR/head" 2>/dev/null
  git cat-file -e "${HEAD}^{commit}" 2>/dev/null || unm "head-missing:${HEAD:0:12}"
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
