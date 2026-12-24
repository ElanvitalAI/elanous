#!/bin/bash
# cell: DR-GOLDEN-IMAGE(0.4.14 · P0) · owner(A): GUARDIAN · 작성 OP DR 손(가) 12-13 · 정본 = 저장소 scripts/dr/ · 트리거 graphs/triggers/hq-golden-daily.yaml
# hq-golden-bake.sh [--apply] [--boot-test] [--sha <sha>] — 본부 골든 이미지 하루 1번 (대표 12-13 11:2x · 05:10 KST 트리거)
#
# 순서: ① 자격 탐침(막히면 rc=3 · census-blind) ② 설치본 sha(eln --version) → HQ repo.git 에서 git archive + origin/main bundle
#   ③ 빌더 VM(family 최신 이미지에서) 기동 ④ guest build(uid 보정 · linger · eln self-update --from 소스 · bare repo 미러)
#   ⑤ live sanitize → SECRET-LEFT none 아니면 이미지 안 굽는다 ⑥ 빌더 정지 → 이미지 elanous-hq-golden-YYYYMMDD-HHMM
#   ⑦ 빌더 삭제(어떤 길로 끝나도 · trap) ⑧ --boot-test: 새 이미지로 시험 VM → ssh+eln --version → 삭제 ⑨ 보존 N(VM 이 쓰는 이미지 제외)
#   ⑩ 원장 golden-ledger.tsv 한 줄(INTERFACES §1 열)
# 안전: 기본 dry-run. 지우는 것은 이 스크립트가 만든 이름(elanous-hq-golden-builder-* · elanous-hq-golden-boottest-* · family 의 옛 이미지)만.
#       비밀 출력 0. 프로젝트/보존/머신은 정책 YAML(graphs/policies/guardian-daily-golden.yaml) 값을 env 로 받는다(기본값은 오늘 판).
set -u
T=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# HQ paths come from resource facts (src/kit/resource-facts/defaults.ts) — no path literal here.
facts_path(){ K=$1 bun -e "const d=await import('$T/../../src/kit/resource-facts/defaults.ts'); const {join}=await import('node:path'); const {homedir}=await import('node:os'); console.log(join(homedir(), ...d[process.env.K]))"; }
SEAT=${ELANOUS_SEAT_STATE:-}; [ -n "$SEAT" ] || [ -n "${DR_DIR:-}" ] || SEAT=$(facts_path DEFAULT_SEAT_STATE_SEGMENTS)
DR=${DR_DIR:-$SEAT/OP/dr-1213}; W=${DR_WORK:-$DR/work}; LEDGER=${GOLDEN_LEDGER:-$DR/golden-ledger.tsv}
POLICY=${GOLDEN_POLICY:-$T/../../graphs/policies/guardian-daily-golden.yaml}
pol(){ [ -f "$POLICY" ] && awk -v k="$1" '$1==k":"{print $2; exit}' "$POLICY"; }
PROJECT=${DR_GCP_PROJECT:-pearlplaygroud}; ZONE=${DR_GCP_ZONE:-asia-northeast3-a}; REGION=${ZONE%-*}
FAMILY=${DR_GOLDEN_FAMILY:-elanous-hq-golden}; KEEP=${DR_GOLDEN_KEEP:-$(pol golden_keep_last_n)}; KEEP=${KEEP:-3}; BMT=${DR_BUILDER_MACHINE:-n2-standard-8}
# The spots share the SSD quota with the builder (12-23: 9,640 of 10,000 GB): pd-standard is outside it.
BDT=${DR_BUILDER_DISK_TYPE:-pd-balanced}
SA=${DR_GCP_SA:-elanous-ops-automation@pearlplaygroud.iam.gserviceaccount.com}
REPO=${DR_HQ_REPO:-$(facts_path DEFAULT_HQ_REPO_SEGMENTS)}; HQD=$(basename "$(dirname "$REPO")")
# G4 12-13: DR tools ride inside the image (same path under the HQ dir) so scene ② runs unattended on the cloud HQ VM.
DRTOOLS=${DR_GOLDEN_TOOLS_DIR:-$DR/tools}
# DR-GOLDEN-PERSIST-REHEARSAL-FIXES: the system node (version · checksum · apt deps) comes from the policy (golden_roles[hq].node) and the
# gate mirror path from the gate-remote defaults — no version or path literal here. Unreadable = failed bake (no silent default).
GNODE=$(cd "$T/../.." && bun -e "const {parse}=await import('yaml'); const fs=await import('node:fs'); const d=parse(fs.readFileSync('$POLICY','utf8')); const r=(d.golden_roles||[]).find(x=>x.role==='hq'); const n=r&&r.node; if(!n||!n.version||!n.sha256||!n.platform) process.exit(3); console.log([n.version,n.platform,n.sha256,(n.apt||[]).join(',')].join(' '))" 2>/dev/null) || GNODE=''
# codex homes = the HQ llm-accounts overlay's `homes:` (+ the default ~/.codex) — names only, as empty 0700 dirs in the image (auth at boot).
GCODEX=$(cd "$T/../.." && bun -e "const {parse}=await import('yaml'); const fs=await import('node:fs'); const {join}=await import('node:path'); const os=await import('node:os'); const p=join(process.env.ELANOUS_STATE_DIR||join(os.homedir(),'.elanous'),'resource-facts','llm-accounts.yaml'); const h=new Set(['.codex']); try { const d=parse(fs.readFileSync(p,'utf8'))||{}; for (const prov of Object.values(d.providers||{})) for (const a of Object.values((prov&&prov.accounts)||{})) for (const x of ((a&&a.homes)||[])) if (typeof x==='string'&&x.startsWith('~/.codex')) h.add(x.slice(2)); } catch {} console.log([...h].sort().join(' '))" 2>/dev/null) || GCODEX=.codex
GMIRROR=$(cd "$T/../.." && bun -e "const m=await import('./src/self-implement/gate-remote.ts'); console.log(m.GATE_REMOTE_DEFAULTS.mirror)" 2>/dev/null) || GMIRROR=''
# FIXED-VM-GOLDEN-ELS-SERVER: ssh Host lines are the registry's role:hq names. Unreadable = no Host lines (the prep script writes none).
GSSH=$(cd "$T/../.." && bun -e "const {hostsByTag}=await import('./src/kit/resource-facts/route.ts'); console.log(hostsByTag('role:hq').join(' '))" 2>/dev/null) || GSSH=''
DRLIST='dr-promote.sh dr-restore.sh cred-restore.sh cred-smoke.sh hq-cloud-services.sh edge-retarget.sh roster-reconcile.sh cred-enum.py'
G(){ gcloud ${DR_GCP_ACCOUNT:+--account=$DR_GCP_ACCOUNT} ${IMP} --project="$PROJECT" "$@" 2> >(grep -v -E 'service account impersonation|NumPy|increasing_the_tcp' >&2); }
: "${DR_GCP_ACCOUNT:=user-email}"
# On a cloud HQ VM the operator account is absent: use the VM's own service account (no --account · no impersonation).
IMP=${SA:+--impersonate-service-account=$SA}; gcloud auth list --format='value(account)' 2>/dev/null | grep -qx "$DR_GCP_ACCOUNT" || { DR_GCP_ACCOUNT=''; IMP=''; }
APPLY=0; BOOT=1; WARM=0; SHA=''
while [ $# -gt 0 ]; do case $1 in --apply) APPLY=1;; --boot-test) BOOT=1;; --refresh-warm) WARM=1;; --sha) SHA=$2; shift;; *) echo "모르는 인자 $1" >&2; exit 2;; esac; shift; done
STAMP=$(TZ=Asia/Seoul date +%Y%m%d-%H%M); D=${STAMP%-*}; IMG=$FAMILY-$STAMP; B=$FAMILY-builder-$STAMP; BT=$FAMILY-boottest-$STAMP
T0=$(date +%s); [ "$APPLY" = 0 ] || mkdir -p "$W"
ledger_error(){ echo '{"outcome":"fail","error":"golden ledger write failed"}'; exit 1; }
[ "$APPLY" = 0 ] || [ -f "$LEDGER" ] || printf 'ts_kst\timage\tfamily\tsha\teln_version\tsize_gb\tbake_sec\tsecrets_scan\tboot_test\tnote\n' > "$LEDGER" || ledger_error
row(){ [ "$APPLY" = 1 ] || return 0; printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$(TZ=Asia/Seoul date '+%F %T')" "$1" "$FAMILY" "${SHA:0:12}" "${ELNV:-?}" "${2:--}" "$(( $(date +%s)-T0 ))" "$3" "$4" "$5" >> "$LEDGER" || ledger_error; }
say(){ echo "[golden $(TZ=Asia/Seoul date +%T)] $*"; }
run(){ if [ $APPLY = 1 ]; then "$@"; else echo "DRY: $*"; fi; }
gssh(){ local vm=$1; shift; G compute ssh "$vm" --zone "$ZONE" --tunnel-through-iap --quiet --command "$*" 2>&1 | grep -v -E '^(WARNING|Using private|$)'; return ${PIPESTATUS[0]}; }
waitssh(){ local i; for i in $(seq 1 30); do gssh "$1" 'echo SSH-OK' 2>/dev/null | grep -q SSH-OK && return 0; sleep 10; done; return 1; }
# Retry only transport failures; preserve the stage output and its own exit status.
stage_ssh(){
  local vm=$1 stage=$2 command=$3 attempt rc output
  for attempt in 1 2 3; do
    output=$(gssh "$vm" "$command"); rc=$?
    if [ "$rc" != 255 ]; then printf '%s\n' "$output"; return "$rc"; fi
    say "$stage: 검사 불가(ssh) — check unavailable (ssh), attempt $attempt/3" >&2
    [ "$attempt" = 3 ] || waitssh "$vm" || true
  done
  return 255
}
cleanup(){ [ $APPLY = 1 ] || return 0; rm -rf $W/worker-setup.sh $W/src.tar.zst $W/repo.bundle $W/repo.shallow $W/dr-tools.tar $W/dr-tools; for vm in $B $BT; do G compute instances describe $vm --zone $ZONE --format='value(name)' >/dev/null 2>&1 && { G compute instances delete $vm --zone $ZONE --delete-disks=all --quiet >/dev/null 2>&1 && say "deleted $vm" >&2 || say "❌ $vm 삭제 실패 — 잔재" >&2; }; done; }
trap cleanup EXIT
fail(){ say "❌ $1"; row "-" "-" "${2:-n/a}" "skip" "FAIL $1"; printf '{"outcome":"fail","error":"%s"}\n' "$1"; exit 1; }

# ① 자격
G compute images list --filter="family=$FAMILY" --format='value(name)' --limit 1 >/dev/null 2>&1 || { say "❌ gcloud 자격 실패($PROJECT) — census-blind"; row - - n/a skip "FAIL credential($PROJECT)"; printf '{"outcome":"fail","error":"credential %s"}\n' "$PROJECT"; exit 3; }
SRCFAM=${DR_GOLDEN_SOURCE_FAMILY:-$FAMILY}   # a new family begins from an existing one
SRCIMG=$(G compute images describe-from-family $SRCFAM --format='value(name)' 2>/dev/null) || fail "family $SRCFAM 비어 있음"
[ -n "$GNODE" ] || fail "정책 golden_roles[hq].node(version·platform·sha256) 를 못 읽음 — $POLICY"
[ -n "$GMIRROR" ] || fail "gate-remote 기본 mirror 경로를 못 읽음"
read -r GNODE_V GNODE_P GNODE_SHA GNODE_APT <<<"$GNODE"
# ② 설치본 sha
[ -n "$SHA" ] || SHA=$(eln --version 2>/dev/null | awk '{print $3}')
[ ${#SHA} -ge 12 ] || fail "설치본 sha 를 못 읽음"
git -C $REPO cat-file -e "$SHA^{commit}" 2>/dev/null || { [ "$APPLY" = 1 ] && timeout 300 git -C $REPO fetch --quiet --no-tags origin "+refs/heads/main:refs/remotes/origin/main" 2>/dev/null; }
git -C $REPO cat-file -e "$SHA^{commit}" 2>/dev/null || fail "repo.git 에 $SHA 없음(fetch 뒤에도)"
say "src image=$SRCIMG sha=${SHA:0:12} → $IMG (apply=$APPLY)"
if [ $APPLY = 1 ]; then
  if [ "$(git -C "$REPO" rev-parse --is-shallow-repository)" = true ]; then
    git -C "$REPO" fetch --unshallow origin main || fail "full history unavailable"
  fi
  nice -n 19 git -C $REPO archive --format=tar --prefix=elanous/ $SHA | zstd -q -f -T4 -3 -o $W/src.tar.zst || fail "git archive"
  # A build sha outside origin/main (a PR head baked before it lands · 12-14 DR-GOLDEN-PERSIST) rides in the bundle as refs/golden/build
  # so the guest can check it out; the temporary ref is removed from the HQ repo right after (origin/main is never touched).
  BREFS=refs/remotes/origin/main
  if ! git -C $REPO merge-base --is-ancestor $SHA refs/remotes/origin/main 2>/dev/null; then git -C $REPO update-ref refs/golden/build $SHA || fail "golden build ref"; BREFS="$BREFS refs/golden/build"; fi
  rm -f $W/repo.bundle; nice -n 19 git -C $REPO bundle create $W/repo.bundle $BREFS >/dev/null 2>&1; brc=$?; git -C $REPO update-ref -d refs/golden/build 2>/dev/null; [ $brc = 0 ] || fail "git bundle (repo mirror) 실패 — 미러 없는 이미지는 굽지 않는다"
  [ -s $W/repo.bundle ] || fail "git bundle 비어 있음"
  [ "$(git -C "$REPO" rev-parse --is-shallow-repository)" = false ] || fail "shallow image source"
  # The gateway builder records its deployed base SHA on HQ. Fixed/tailnet builds need no upload.
  if [ -s "$DR/spot-gateway-base" ]; then
    bash "$T/spot-gateway-image.sh" daily "$REPO" "$(cat "$DR/spot-gateway-base")" > "$W/spot-bundle.next" \
      && mv "$W/spot-bundle.next" "$DR/spot-bundle" || say "Gateway bundle unavailable; check the private bucket and image base"
  fi
  # DR tools: every listed tool must exist (an image without them cannot run scene ②) and the staged set must scan secrets-zero.
  rm -rf $W/dr-tools; mkdir -p $W/dr-tools
  for f in $DRLIST; do [ -f "$DRTOOLS/$f" ] || fail "DR 도구 없음: $f ($DRTOOLS)"; cp -p "$DRTOOLS/$f" $W/dr-tools/ && [ -s $W/dr-tools/$f ] || fail "DR 도구 복사 실패: $f"; done
  scan=$(bash ${DR_GOLDEN_SECRET_SCAN:-$T/golden-secret-scan.sh} $W/dr-tools); src=$?; echo "$scan" | sed 's/^/  /'
  [ $src = 0 ] || fail "DR 도구 비밀 검사 실패(rc=$src) — 이미지 안 굽는다" fail
  tar -C $W/dr-tools -cf $W/dr-tools.tar . || fail "DR 도구 tar 실패"
fi
# ③ 빌더
run G compute instances create $B --zone $ZONE --machine-type $BMT --image $SRCIMG --boot-disk-type $BDT \
  --service-account $SA --scopes cloud-platform --labels role=hq-golden-builder,owner=guardian,cell=dr-golden-image --metadata enable-oslogin=FALSE --quiet >/dev/null || fail "빌더 생성"
[ $APPLY = 1 ] && { waitssh $B || fail "빌더 ssh"; }
# ④ guest build and standby service units
UNIT_COUNT=$(cd "$T/../.." && bun -e 'import { standbyHqServiceSpecs } from "./src/hq/standby-services.ts"; import { homedir } from "node:os"; console.log(standbyHqServiceSpecs({ home: homedir(), platform: "linux" }).length)')
[[ "$UNIT_COUNT" =~ ^[1-9][0-9]*$ ]] || fail "standby unit inventory unavailable"
EXPECTED_UNITS="units $UNIT_COUNT/$UNIT_COUNT"
UNITS_JSON=null
UNIT_COMMAND="sudo -u ${GOLDEN_USER:-user} -H bash -c 'export PATH=\$HOME/.bun/bin:\$HOME/.local/bin:\$PATH; eln hq standby-units --install'"
if [ $APPLY = 1 ]; then
  G compute scp $W/src.tar.zst $W/dr-tools.tar $T/golden-build-guest.sh $T/golden-els-hand-prep.sh $T/golden-sanitize-live.sh $T/golden-secret-scan.sh $T/hq-cloud-startup.sh $B:/tmp/ --zone $ZONE --tunnel-through-iap --quiet >/dev/null 2>&1 || fail "scp src"
  G compute scp $W/repo.bundle $B:/tmp/ --zone $ZONE --tunnel-through-iap --quiet >/dev/null 2>&1 || fail "scp repo bundle"
  out=$(stage_ssh "$B" guest "sudo GOLDEN_HQ_DIR=$HQD GOLDEN_DR_TOOLS='$DRLIST' GOLDEN_NODE_VERSION=$GNODE_V GOLDEN_NODE_PLATFORM=$GNODE_P GOLDEN_NODE_SHA256=$GNODE_SHA GOLDEN_APT='$GNODE_APT' GOLDEN_GATE_MIRROR='$GMIRROR' GOLDEN_SSH_HOSTS='$GSSH' bash /tmp/golden-build-guest.sh $SHA"); grc=$?; echo "$out" | sed 's/^/  /'
  [ "$grc" = 255 ] && fail "ssh-unreachable (guest)"
  # a failed required guest step (checkout · install · nexus build · self-update) must not bake: an older install with the same sha is not proof
  [ $grc = 0 ] || fail "guest build rc=$grc"
  echo "$out" | grep -q '^BUILD-FAIL' && fail "guest build: $(echo "$out" | awk '/^BUILD-FAIL/{print $2; exit}')"
  echo "$out" | grep -q '^BUILD-OK' || fail "guest build: no BUILD-OK"
  echo "$out" | grep -q 'STEP els-hand-prep ' || fail "guest build: els hand prep missing"
  ELNV=$(echo "$out" | awk '/^ELN /{print $2}')
  echo "$out" | grep -q "^NODE $GNODE_V\$" || fail "guest node ≠ $GNODE_V(정책) — $(echo "$out" | awk '/^NODE /{print $2; exit}')"
  echo "$out" | grep '^ELN ' | grep -q "${SHA:0:12}" || fail "설치본이 ${SHA:0:12} 아님"
  uout=$(stage_ssh "$B" standby-units "$UNIT_COMMAND"); urc=$?
  printf '%s\n' "$uout"
  [ "$urc" = 0 ] && grep -Fxq "$EXPECTED_UNITS" <<<"$uout" || fail "standby units installation or verification failed"
  UNITS_JSON="\"$EXPECTED_UNITS\""
  source "$T/golden-worker.sh"
  worker_script "$T" > "$W/worker-setup.sh" || fail "official worker tools unavailable"
  G compute scp "$W/worker-setup.sh" "$B:/tmp/" --zone "$ZONE" --tunnel-through-iap --quiet || fail "worker setup transfer"
  # ⑤ sanitize
  sout=$(stage_ssh "$B" sanitize "sudo GOLDEN_WORKER_SETUP=/tmp/worker-setup.sh GOLDEN_HQ_DIR=$HQD GOLDEN_CODEX_HOMES='$GCODEX' bash /tmp/golden-sanitize-live.sh"); src=$?; echo "$sout" | sed 's/^/  /'
  [ "$src" = 255 ] && fail "ssh-unreachable (sanitize)" fail
  echo "$sout" | awk '/^SECRET-LEFT:$/ { if (getline > 0 && $0 ~ /[^[:space:]]/) found=1 } END { exit !found }' && fail "비밀 잔여 — secrets remain; image not baked" fail
  [ "$src" = 0 ] || fail "sanitize failed rc=$src" fail
  echo "$sout" | grep -q '^SECRET-LEFT none$' || fail "sanitize: no clean scan result" fail
  echo "$sout" | grep -q '^LAYOUT ok' || fail "운영 집 배치(~/.elanous 심볼릭) 실패" fail
else
  echo "DRY: install standby units ($UNIT_COUNT planned): $UNIT_COMMAND"
fi
# ⑥ 정지 → 이미지
run G compute instances stop $B --zone $ZONE --quiet >/dev/null || fail "빌더 정지" ok
CANDIDATE=$IMG-candidate
run G compute images create $CANDIDATE --source-disk=$B --source-disk-zone=$ZONE --storage-location=$REGION \
  --labels=role=hq,cell=dr-golden-image,sha=${SHA:0:12},eln_version=$(echo "${ELNV:-unknown}" | tr '.' '-' | tr -cd 'a-z0-9-' | cut -c1-60),built_from=$(echo $SRCIMG | cut -c1-60),delete_after=$(date -v+4d +%Y%m%d 2>/dev/null || date -d '+4 day' +%Y%m%d) --quiet >/dev/null || fail "이미지 생성" ok
# The candidate has no family, even during the interval between API calls.
SIZE=$( [ $APPLY = 1 ] && G compute images describe $CANDIDATE --format='value(archiveSizeBytes)' 2>/dev/null | awk '{printf "%.1f", $1/1e9}')
run G compute instances delete $B --zone $ZONE --delete-disks=all --quiet >/dev/null 2>&1 || true
# ⑧ boot test
# G4: the image carries the DR tools, and the startup-script is a no-op when there is no decision (a boot test never promotes).
boot_g4(){
  # 12-14 01:01: the ssh user of the boot test is not the image owner (impersonated SA → OS Login user) and the owner's home is
  # 0700 → «cd: Permission denied» failed a correct image. Check the tools AS the owner.
  local o rc; o=$(stage_ssh "$1" boot "sudo -u ${GOLDEN_USER:-user} -H bash -c 'cd \$HOME/$HQD/seat-state/OP/dr-1213/tools && for f in $DRLIST; do test -s \$f || exit 9; done && echo TOOLS-OK'; sudo DR_STARTUP_ROLE=hq-cloud-hq DR_STARTUP_PULL=true DR_STARTUP_STATE=/tmp/g4st DR_STARTUP_HQ_DIR=$HQD /usr/local/bin/hq-cloud-startup.sh"); rc=$?; [ "$rc" = 0 ] || return "$rc"
  echo "$o" | sed 's/^/  boot-g4: /'; echo "$o" | grep -q '^TOOLS-OK' && echo "$o" | grep -q '"outcome":"noop-no-decision"'; }
verify_worker(){
  local secret tag line probe answer tip
  read -r secret tag < <(bun "$T/golden-worker.ts" join) || return 1
  # Ephemeral spot ACL, on the disposable boot VM only. Never put the key in argv or metadata.
  line=$(eln secret env --names "$secret" 2>/dev/null) || return 1
  local pattern="^export $secret='([A-Za-z0-9_-]+)'$"
  [[ $line =~ $pattern ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}" | gssh "$BT" "sudo tailscale up --reset --auth-key=file:/dev/stdin --advertise-tags=$tag --hostname=$BT" >/dev/null || return 1
  probe=$(set -o pipefail; bun "$T/golden-worker.ts" probe | base64 | tr -d '\n') || return 1
  answer=$(stage_ssh "$BT" readiness "echo $probe | base64 -d | sudo -u $GU -H bash -s # worker-readiness") || {
    local rc=$?
    echo "$answer" | grep '^gate_runtime=' >&2
    return "$rc"
  }
  tip=$(git -C "$REPO" show -s --format=%ct origin/main) || return 1
  # One line per image: every check, its answer, and what failed. Read it to see what the next image must hold.
  local said rc=0; said=$(bun "$T/golden-worker.ts" verify "$tip" "$ELNV" <<<"$answer") || rc=$?
  [ -z "$said" ] || jq -c --arg image "$IMG" --arg family "$FAMILY" --arg sha "$SHA" '{image:$image,family:$family,sha:$sha} + .' <<<"$said" >> "${LEDGER%/*}/image-checks.jsonl" || ledger_error
  return "$rc"
}
GU=${GOLDEN_USER:-$(bun "$T/golden-worker.ts" user)}
BOOTR=skip
if [ $BOOT = 1 ] && [ $APPLY = 1 ]; then
  bt0=$(date +%s)
  bootrc=1
  if G compute instances create $BT --zone $ZONE --machine-type "$BMT" --image $CANDIDATE --boot-disk-type $BDT --labels role=hq-golden-boottest,owner=guardian,cell=dr-golden-image --metadata enable-oslogin=FALSE --quiet >/dev/null && waitssh $BT; then
    bootout=$(stage_ssh "$BT" boot "sudo -u $GU"' -H bash -lc "export PATH=\$HOME/.bun/bin:\$HOME/.local/bin:\$PATH; eln --version"'); bootrc=$?
    if [ "$bootrc" = 0 ] && echo "$bootout" | grep -q "${SHA:0:12}"; then boot_g4 "$BT" && verify_worker; bootrc=$?; elif [ "$bootrc" = 0 ]; then bootrc=1; fi
  fi
  if [ "$bootrc" = 0 ]; then BOOTR="ok($(( $(date +%s)-bt0 ))s)"; elif [ "$bootrc" = 255 ]; then BOOTR=ssh-unreachable; else BOOTR=fail; fi
  G compute instances delete $BT --zone $ZONE --delete-disks=all --quiet >/dev/null 2>&1
fi
PROMOTED=false
if [ $APPLY = 1 ]; then
  case $BOOTR in
    ok*) G compute images create "$IMG" --source-image="$CANDIDATE" --family="$FAMILY" --storage-location="$REGION" \
      --labels="role=hq,cell=dr-golden-image,sha=${SHA:0:12},eln_version=${ELNV//./-}" --quiet >/dev/null && PROMOTED=true || BOOTR=fail ;;
  esac
  G compute images delete "$CANDIDATE" --quiet >/dev/null || say "Candidate cleanup failed: $CANDIDATE"
fi
# ⑧b 웜 대기 hq-cloud 를 새 이미지로 갈기(정지 상태일 때만 · RUNNING = 승격된 본부일 수 있어 건드리지 않음)
WARMR=skip
UP=${DR_HQ_UP_SCRIPT:-$T/hq-cloud-up.sh}
if [ $WARM = 1 ] && [ $APPLY = 1 ] && [ $PROMOTED = true ]; then
  wj=$(DR_DIR="$DR" bash "$UP" --provision --replace --image "$IMG"); rc=$?
  echo "  warm: $wj"
  if [ "$rc" = 0 ] && grep -Fq '"ready":true' <<<"$wj"; then WARMR=ok
  elif [ "$rc" = 5 ]; then WARMR=skip-running
  else WARMR=fail
  fi
elif [ $WARM = 1 ] && [ $APPLY = 1 ]; then WARMR=skip-unverified
fi
# ⑨ 보존 N — 어떤 VM 디스크의 sourceImage 도 아닌 것만
if [ $APPLY = 1 ]; then
  PRUNE=ok
  if ! used=$(G compute disks list --format='value(sourceImage.basename())' 2>/dev/null); then
    PRUNE=census-fail; say "❌ disk census 실패 — 이미지 정리 안 함(쓰는 이미지를 지울 수 있다)"
  else used=$(echo "$used" | sort -u)
  G compute images list --filter="family=$FAMILY" --sort-by=~creationTimestamp --format='value(name)' 2>/dev/null | tail -n +$((KEEP+1)) | while read -r old; do
    echo "$used" | grep -qx "$old" && { say "keep $old (VM 이 씀)"; continue; }
    G compute images delete $old --quiet >/dev/null 2>&1 && say "pruned $old"; done
  # Legacy boot-failed images stayed DEPRECATED (label boot=fail · outside the family list above): keep this run's own (re-test), delete
  # the older ones not used by any disk — `images list` hides DEPRECATED without --show-deprecated (#46091 review r2).
  G compute images list --show-deprecated --filter="family=$FAMILY AND labels.boot=fail" --format='value(name)' 2>/dev/null | while read -r old; do
    [ "$old" = "$IMG" ] && continue
    echo "$used" | grep -qx "$old" && { say "keep $old (VM 이 씀)"; continue; }
    G compute images delete $old --quiet >/dev/null 2>&1 && say "pruned boot-failed $old"; done
  fi
fi
# ⑩ 원장
[ $APPLY = 1 ] && row "$IMG" "${SIZE:--}" ok "$BOOTR" "project=$PROJECT builder=$BMT src=$SRCIMG warm=$WARMR promoted=$PROMOTED prune=${PRUNE:-skip} $EXPECTED_UNITS"
say "done image=$IMG boot=$BOOTR sec=$(( $(date +%s)-T0 ))"
[ "$BOOTR" = ssh-unreachable ] && { printf '{"outcome":"fail","error":"ssh-unreachable (boot)","image":"%s"}\n' "$IMG"; exit 1; }
[ "$BOOTR" = fail ] && { printf '{"outcome":"fail","error":"boot test failed","image":"%s"}\n' "$IMG"; exit 1; }
case $WARMR in fail*) printf '{"outcome":"fail","error":"warm standby refresh %s","image":"%s"}\n' "$WARMR" "$IMG"; exit 1;; esac
printf '{"outcome":"ok","image":"%s","boot":"%s","apply":%s,"promoted":%s,"warm":"%s","prune":"%s","unitsPlanned":%s,"units":%s}\n' "$IMG" "$BOOTR" "$APPLY" "$PROMOTED" "$WARMR" "${PRUNE:-skip}" "$UNIT_COUNT" "$UNITS_JSON"
