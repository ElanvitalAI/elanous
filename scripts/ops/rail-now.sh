#!/bin/zsh
# ISOLATED COPY (OP #271128 · RAIL-PIN-DESIRED-SHA): hardened successor candidate for seat-state/OP/tools/rail-now.sh.
# Switches DESIRED.json pinning, DESIRED.prev.json fail-closed backup, .rail-now.lock serialization, local exact-SHA
# checkout/verify, and failure rollback to `eln rail run` (`src/cli/rail-ledger-cli.ts`).
# Does NOT overwrite live OP/tools/rail-now.sh without explicit OP/JUD cutover approval.
export TZ=Asia/Seoul
_LINUX=0; [[ $(uname -s) == Linux ]] && _LINUX=1

SS="${ELANOUS_SEAT_STATE:-$HOME/elanous-hq/seat-state}"
ELANOUS_BIN="${ELANOUS_BIN:-eln}"
REPO_GIT="${RAIL_REPO_GIT:-$HOME/elanous-hq/repo.git}"
RAIL_EDGE="${RAIL_EDGE_DIR:-$HOME/elanous-hq/work/OP-rail-edge}"
RAIL_DIR="${RAIL_DIR:-$SS/OP/rail}"
DESIRED_HELPER="${RAIL_DESIRED_PY:-$SS/RES/tools/rail-desired.py}"
PHASE_HELPER="${RAIL_PHASE_PY:-$SS/RES/tools/phase.py}"

_git() {
  if [[ -n ${RAIL_GIT_BIN:-} ]]; then
    "$RAIL_GIT_BIN" "$@"
  elif (( _LINUX )); then
    git "$@"
  else
    bun "$SS/../seats/OP/bin/elanous.mjs" git "$@"
  fi
}
_svc_restart() { if (( _LINUX )); then systemctl --user restart "$1.service"; else launchctl kickstart -k "gui/$(id -u)/$1"; fi; }
_svc_exists() { if (( _LINUX )); then [[ -f "$HOME/.config/systemd/user/$1.service" ]]; else [[ -f "$HOME/Library/LaunchAgents/$1.plist" ]]; fi; }

# Phase guard (PHASE-PROFILES): hard-rehearsal/gate-window/publish forbid rail.
if [[ -f $PHASE_HELPER ]]; then
  _phinfo=$(python3 "$PHASE_HELPER" --json 2>/dev/null | python3 -c "import sys,json;d=json.load(sys.stdin);print(d['phase'],int(d['rules']['rail']))" 2>/dev/null || true)
  if [[ -n $_phinfo && ${_phinfo##* } == 0 ]]; then
    print -u2 "rail-now: 국면 ${_phinfo% *} — 레일 금지(PHASE-PROFILES) · 국면을 바꾸는 길(OP PHASE.json)뿐"
    exit 9
  fi
fi

# Resolve targets before Git, SSH, or the desired-SHA ledger can be touched.
RAIL_SUBSET=1
if [[ -n ${RAIL_HOSTS:-} ]]; then
  HOSTS=(${=RAIL_HOSTS})
else
  _workers=$("${RAIL_FACTS_CLI:-$ELANOUS_BIN}" world facts get workers --json) || {
    print -u2 "rail-now: world-fact workers unavailable"
    exit 1
  }
  _workers=$(print -r -- "$_workers" | python3 -c '
import json, re, sys
hosts = json.load(sys.stdin)
if not isinstance(hosts, list) or any(not isinstance(h, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", h) or h == "local" for h in hosts):
    sys.exit("rail-now: invalid worker list")
print(" ".join(dict.fromkeys(hosts)))
') || exit 1
  HOSTS=(local ${=_workers})
  (( _LINUX )) || RAIL_SUBSET=0
fi
if (( ${#HOSTS} == 0 )); then
  print -u2 "rail-now: no rail targets"
  exit 2
fi
for _host in "${HOSTS[@]}"; do
  if [[ ! $_host =~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' ]]; then
    print -u2 "rail-now: unsafe hostname: $_host"
    exit 2
  fi
done

# One stdout record per remote attempt, scoped to this invocation.
rail_result() {
  python3 -c '
import json, re, sys
host, version, rc, tail = sys.argv[1:]
sha = re.search(r"\b[0-9a-f]{40}\b", version)
print("rail-result " + json.dumps(dict(host=host, installedSha=sha[0] if sha else None, rc=int(rc), logTail=tail[-200:])))
' "$1" "$2" "$3" "$4"
}

# Ensure OP-rail-edge exists and knows latest origin/main before wrapping in `eln rail run`.
[ -d "$RAIL_EDGE" ] || _git -C "$REPO_GIT" worktree add -q --detach "$RAIL_EDGE" refs/remotes/origin/main || { print -u2 "rail-now: OP-rail-edge 만들기 실패"; exit 1; }
cd "$RAIL_EDGE" && _git fetch -q origin main || { print -u2 "rail-now: origin/main fetch 실패"; exit 1; }

# Self-wrap under `eln rail run` so concurrent runs serialize on .rail-now.lock and DESIRED.json/DESIRED.prev.json are managed atomically.
if [[ ${ELANOUS_RAIL_LOCK_HELD:-0} != 1 ]]; then
  export ELANOUS_ACTOR="${ELANOUS_ACTOR:-${RAIL_ACTOR:-OP}}"
  export ELANOUS_WHY="${ELANOUS_WHY:-${RAIL_WHY:-rail-now}}"
  _script="${0:A}"
  if [[ ${RAIL_USE_DESIRED:-0} == 1 ]]; then
    exec "$ELANOUS_BIN" rail run --rail-dir "$RAIL_DIR" --use-desired ${RAIL_EXPECTED_SHA:+--expected-sha "$RAIL_EXPECTED_SHA"} --hosts "${RAIL_HOSTS:-all}" -- zsh "$_script" "$@"
  fi
  exec "$ELANOUS_BIN" rail run --rail-dir "$RAIL_DIR" --pin-repo "$RAIL_EDGE" --hosts "${RAIL_HOSTS:-all}" --rollback-on-fail -- zsh "$_script" "$@"
fi

# Skip unreachable hosts cleanly (override with RAIL_SKIP_PROBE=1 in isolated harnesses).
rail_failed=0
if [[ ${RAIL_SKIP_PROBE:-0} != 1 ]]; then
  _live=(); _dead=(); _tmp=$(mktemp -d)
  for _h in ${HOSTS[@]}; do [ "$_h" = local ] && continue; ( timeout 6 ssh -o ConnectTimeout=4 -o BatchMode=yes "$_h" true >/dev/null 2>&1 && touch "$_tmp/$_h" ) & done; wait
  for _h in ${HOSTS[@]}; do if [ "$_h" = local ] || [ -e "$_tmp/$_h" ]; then _live+=($_h); else _dead+=($_h); fi; done; rm -rf "$_tmp"
  if [ ${#_dead[@]} -gt 0 ]; then
    if [[ -n ${RAIL_HOSTS:-} ]]; then rail_failed=1; fi
    for _h in "${_dead[@]}"; do rail_result "$_h" "" 1 "SSH probe failed"; done
    print "rail-now: skipping unreachable hosts = ${_dead[*]} (live = ${_live[*]})"
    HOSTS=(${_live[@]}); RAIL_SUBSET=1
  fi
fi
if (( ${#HOSTS} == 0 )); then
  print -u2 "rail-now: no reachable rail targets"
  exit 1
fi
rail_has() { (( ${HOSTS[(Ie)$1]} )); }

# Resolve exact pinned SHA; catchup (`RAIL_USE_DESIRED=1`) requires 1 host and reads host/global desired.
_ds="${RAIL_PINNED_SHA:-${RAIL_SHA:-}}"
if [[ ${RAIL_USE_DESIRED:-0} == 1 ]]; then
  [[ $RAIL_SUBSET == 1 && ${#HOSTS} == 1 ]] || { print -u2 "rail-now: pinned catchup requires one host"; exit 9; }
  if [[ -f $DESIRED_HELPER ]]; then
    _ds=$(RAIL_DESIRED_ROOT="$RAIL_DIR" python3 "$DESIRED_HELPER" get "${HOSTS[1]}") || exit 9
  elif [[ -z $_ds ]]; then
    _ds=$("$ELANOUS_BIN" rail desired --dir "$RAIL_DIR" --json | python3 -c "import sys,json;d=json.load(sys.stdin)['desired'];print(d['sha'] if d else '')") || exit 9
  fi
  [[ -z ${RAIL_EXPECTED_SHA:-} || $_ds == "$RAIL_EXPECTED_SHA" ]] || { print -u2 "rail-now: desired changed"; exit 9; }
elif (( RAIL_SUBSET == 1 )) && [[ -n $_ds && -f $DESIRED_HELPER ]]; then
  RAIL_DESIRED_ROOT="$RAIL_DIR" python3 "$DESIRED_HELPER" set "$_ds" "${HOSTS[@]}" || { print -u2 "rail-now: host desired 기록 실패"; exit 9; }
fi

[[ $_ds =~ ^[0-9a-f]{40}$ ]] || { print -u2 "rail-now: invalid pinned desired SHA ($_ds)"; exit 9; }
if [[ -n ${RAIL_EXPECTED_SHA:-} && $_ds != "$RAIL_EXPECTED_SHA" ]]; then
  print -u2 "rail-now: pinned SHA ($_ds) != RAIL_EXPECTED_SHA (${RAIL_EXPECTED_SHA})"
  exit 9
fi

# Pin edge checkout to the exact desired SHA (never drifting back to moving origin/main).
cd "$RAIL_EDGE" && _git checkout -q --detach "$_ds" >/dev/null 2>&1 || { print -u2 "rail-now: exact SHA checkout 실패 ($_ds)"; exit 1; }
edge_sha=$(_git rev-parse HEAD) || exit 1
[[ "$edge_sha" == "$_ds" ]] || { print -u2 "rail-now: edge checkout SHA mismatch ($edge_sha != $_ds)"; exit 1; }

if rail_has local; then
  cd "$RAIL_EDGE" || exit 1
  if [[ ${RAIL_SKIP_DEPS:-0} != 1 ]]; then
    bun install --frozen-lockfile >/tmp/op-rail-install.log 2>&1 || exit 1
    (cd apps/pwa && bun install --frozen-lockfile >>/tmp/op-rail-install.log 2>&1) || exit 1
  fi
  local_out=$(ELANOUS_ACTOR="${RAIL_ACTOR:-${ELANOUS_ACTOR:-OP}}" ELANOUS_WHY="rail-now:local ${RAIL_WHY:-}" ELANOUS_INSTALL_INTERACTIVE=1 ELANOUS_INSTALL_ANSWER=y ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true "$ELANOUS_BIN" self-update --from "$RAIL_EDGE" --dev 2>&1) || {
    print -u2 "local: self-update 실패"
    print -r -- "$local_out" | tail -20 >&2
    exit 1
  }
  local_ver=$("$ELANOUS_BIN" --version 2>/dev/null) || exit 1
  [[ "$local_ver" == *"$_ds"* ]] || { print -u2 "local: installed SHA mismatch version=$local_ver expected=$_ds"; exit 1; }
  print "local: installed=$_ds ($local_ver)"
  "$ELANOUS_BIN" rail install-fence verified local || print -u2 "HQ probe deferred to rail harvest"
  if [[ ${RAIL_SKIP_SERVICES:-0} != 1 ]]; then
    print "local nexus: $((O=$HOME/.local/share/elanous/current/node_modules/elanous/apps/pwa/out; [ -d "$O" ] && [ ! -L "$O" ] && mv "$O" "$O.pre-rail-$(date +%H%M)"; "$ELANOUS_BIN" nexus build >"$SS/OP/tools/rail-mbp-nexus-build.log" 2>&1 && _svc_restart com.elanous.nexus && echo rebuilt) || echo nexus-build-failed)"
    _svc_exists com.elanous.telegram && print "local telegram runner: $(_svc_restart com.elanous.telegram >/dev/null 2>&1 && echo restarted || echo restart-failed)"
  fi
fi

if [[ ${RAIL_SKIP_SERVICES:-0} != 1 ]]; then
  rail_has local && [ -f "$SS/OP/tools/els-refresh.sh" ] && zsh "$SS/OP/tools/els-refresh.sh" local
  [ -f "$SS/OPS/tools/latest-refresh.sh" ] && zsh "$SS/OPS/tools/latest-refresh.sh"
fi

CMD='set -e; repo=$HOME/elanous-hq/repo.git; if [ -e "$HOME/source/elanous-agent/.git" ]; then repo=$HOME/source/elanous-agent; fi; if [ -d ~/source/elanous-rail-edge ]; then cd ~/source/elanous-rail-edge; remote=$(git remote | grep -x origin || git remote | grep -x github); git fetch -q "$remote" main; git checkout -q --detach "$RAIL_SHA"; else remote=$(git -C "$repo" remote | grep -x origin || git -C "$repo" remote | grep -x github); git -C "$repo" fetch -q "$remote" main; git -C "$repo" worktree add -q --detach ~/source/elanous-rail-edge "$RAIL_SHA"; cd ~/source/elanous-rail-edge; fi; bun install --frozen-lockfile >/tmp/rail-install.log 2>&1 || { rc=$?; tail -20 /tmp/rail-install.log; exit "$rc"; }; (cd apps/pwa && bun install --frozen-lockfile >>/tmp/rail-install.log 2>&1) || { rc=$?; tail -20 /tmp/rail-install.log; exit "$rc"; }; ELANOUS_INSTALL_INTERACTIVE=1 ELANOUS_INSTALL_ANSWER=y ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true eln self-update --from ~/source/elanous-rail-edge --dev >/tmp/rail-self-update.log 2>&1 || { rc=$?; tail -20 /tmp/rail-self-update.log; exit "$rc"; }; installed=$(eln --version); expected=$(git -C ~/source/elanous-rail-edge rev-parse HEAD); [[ "$installed" == *"$expected"* ]] || { tail -20 /tmp/rail-self-update.log; exit 1; }'

rail_pids=()
for h in ${HOSTS:#local}; do
  (
    "$ELANOUS_BIN" rail install-fence begin "$h" || exit 1
    trap '"$ELANOUS_BIN" rail install-fence end "$h"' EXIT
    rail_out=$(timeout 800 ssh -o ConnectTimeout=10 -o BatchMode=yes "$h" "RAIL_SHA=$_ds RAIL_EXPECTED_SHA=$_ds ELANOUS_ACTOR=${RAIL_ACTOR:-${ELANOUS_ACTOR:-OP}} ELANOUS_WHY=rail-now:$h bash -lc '$CMD'" 2>&1)
    rail_rc=$?
    if (( rail_rc != 0 )); then
      installed=$(timeout 30 ssh -o ConnectTimeout=10 -o BatchMode=yes "$h" 'eln --version' 2>/dev/null)
      log_tail=$(print -r -- "$rail_out" | tail -1)
      rail_result "$h" "$installed" "$rail_rc" "$log_tail"
      print "$h: remote-install-rc=$rail_rc $log_tail"
      exit $rail_rc
    fi
    verify=$(timeout 30 ssh -o ConnectTimeout=10 -o BatchMode=yes "$h" 'installed=$(eln --version) || exit 1; printf "installed=%s\n" "$installed"; expected=$(git -C ~/source/elanous-rail-edge rev-parse HEAD) || exit 1; case "$installed" in *"$expected"*) printf "checkout=%s\n" "$expected";; *) printf "installed-mismatch checkout=%s\n" "$expected"; exit 1;; esac' 2>&1)
    verify_rc=$?
    installed=$(print -r -- "$verify" | sed -n 's/^installed=//p')
    rail_result "$h" "$installed" "$verify_rc" "$(print -r -- "$verify" | tail -1)"
    print "$h: $verify"
    exit $verify_rc
  ) &
  rail_pids+=($!)
done
for rail_pid in ${rail_pids[@]}; do wait $rail_pid || rail_failed=1; done
if [[ ${RAIL_SKIP_SERVICES:-0} != 1 ]]; then
  for h in ${HOSTS:#local}; do rail_has "$h" && [ -f "$SS/OP/tools/els-refresh.sh" ] && zsh "$SS/OP/tools/els-refresh.sh" "$h"; done
fi
(( rail_failed == 0 )) || exit 1

if [[ ${RAIL_USE_DESIRED:-0} == 1 && $RAIL_SUBSET == 1 ]]; then
  print "rail-now: pinned subset complete; mirror and pin unchanged"
  exit 0
fi

if (( _LINUX && RAIL_SUBSET )) || ! rail_has gcp1; then
  print "rail-now: subset=${HOSTS[*]} — skipping mirror and image pin"
  exit 0
fi

if [[ ${RAIL_SKIP_SERVICES:-0} != 1 ]]; then
  GCP1_MAIN=$(_git -C "$RAIL_EDGE" rev-parse "$_ds") || exit 1
  GCP1_BASE=$(timeout 30 ssh -o ConnectTimeout=8 -o BatchMode=yes gcp1 'git --git-dir="$HOME/mirror/elanous-agent.git" rev-parse refs/heads/main') || { print "gcp1: mirror SHA 조회 실패"; exit 1; }
  if [ "$GCP1_BASE" != "$GCP1_MAIN" ]; then
    git -C "$RAIL_EDGE" merge-base --is-ancestor "$GCP1_BASE" "$GCP1_MAIN" || { print "gcp1: mirror가 rail pinned SHA의 조상이 아님 — 중단"; exit 1; }
    GCP1_BUNDLE=$(mktemp /tmp/rail-now-gcp1.XXXXXX.bundle) || exit 1
    git -C "$RAIL_EDGE" bundle create "$GCP1_BUNDLE" "$_ds" "^$GCP1_BASE" || exit 1
    scp -q -o ConnectTimeout=8 "$GCP1_BUNDLE" gcp1:/tmp/rail-now-origin-main.bundle || exit 1
    timeout 30 ssh -o ConnectTimeout=8 -o BatchMode=yes gcp1 'git --git-dir="$HOME/mirror/elanous-agent.git" fetch -q /tmp/rail-now-origin-main.bundle refs/remotes/origin/main:refs/heads/main && python3 -c "from pathlib import Path; Path(\"/tmp/rail-now-origin-main.bundle\").unlink(missing_ok=True)"' || exit 1
    python3 -c 'from pathlib import Path; Path("'"$GCP1_BUNDLE"'").unlink(missing_ok=True)'
  fi
  [ -z "${SKIP_PIN:-}" ] && [ -f "$SS/OP/tools/image-pin-now.sh" ] && { zsh "$SS/OP/tools/image-pin-now.sh" || exit $?; }
fi
exit 0
