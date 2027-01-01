#!/bin/bash
# cell: DR-GOLDEN-IMAGE(0.4.14 · P0) · owner(A): GUARDIAN · 작성 OP DR 손(가) 12-13 · expires: 2026-12-31
# hq-cloud-up.sh [--provision [--replace] [--final-machine <type>]] [--role hq|worker] [--image latest|<name>] [--dry-run] [--name hq-cloud] [--machine n4-highcpu-80] [--disk-type hyperdisk-balanced]  (워커: --role worker --machine n4-highcpu-64 · 대표 12:4x 형상)
# 사양(총괄 12-13 확정): 클라우드 본부 VM «hq-cloud» 는 골든 이미지로 만들어 **평소 정지(stopped)로 대기**한다(정지 디스크 비용 승인).
#   기본(승격): hq-cloud 가 있으면 start 만 → ssh → 보정 → ready · 없으면 이미지로 새로 만든다(콜드 폴백).
#   --provision: 이미지로 hq-cloud 를 만들고 확인 뒤 **정지**해 둔다(--replace = verify staged HQ disk before swap · 매일 굽기 뒤 갱신).
#   gcp-dream 은 SA hq-cloud-starter(커스텀 역할 hqCloudStarter = compute.instances.start/get · 이 인스턴스에만 바인딩)로 start 만 할 수 있다.
#   온디맨드(스팟 금지) · 마지막 줄 JSON {"vm","tailnet","ready","boot_sec",...}
# 하는 일: start 또는 생성 → ssh 대기 → 홈 uid 보정(이미지 주인 uid ≠ 게스트 에이전트 uid · 12-13 리허설 실측)
#          → linger → eln --version 확인 → tailnet 합류 훅(필수 · hq-cloud-tailnet-join.sh — 금고 복원·합류·판단 당기기 길 확인 · 비밀은 이 스크립트가 다루지 않는다).
# 하지 않는 것: 원장 복원(dr-restore.sh) · 임대·승격(dr-promote.sh) · 비밀 출력.
set -u
T=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# HQ paths come from resource facts (src/kit/resource-facts/defaults.ts) — no path literal here.
facts_path(){ K=$1 bun -e "const d=await import('$T/../../src/kit/resource-facts/defaults.ts'); const {join}=await import('node:path'); const {homedir}=await import('node:os'); console.log(join(homedir(), ...d[process.env.K]))"; }
SEAT=${ELANOUS_SEAT_STATE:-}; [ -n "$SEAT" ] || [ -n "${DR_DIR:-}" ] || SEAT=$(facts_path DEFAULT_SEAT_STATE_SEGMENTS)
DR=${DR_DIR:-$SEAT/OP/dr-1213}
PROJECT=${DR_GCP_PROJECT:-example-project}; ZONE=${DR_GCP_ZONE:-asia-northeast3-a}; FAMILY=${DR_GOLDEN_FAMILY:-elanous-hq-golden}
SA=${DR_GCP_SA:-elanous-ops-automation@example-project.iam.gserviceaccount.com}; : "${DR_GCP_ACCOUNT:=user-email}"
# The SA attached to the VM is not the creator SA: a promoted cloud HQ restores its credentials and state chain with its own identity
# (vault + DR bucket objectViewer only · DR-1213 scene-2 e2e G1: the creator SA got "permission denied" on all three). DR_VM_SA overrides.
VMSA=${DR_VM_SA:-hq-dr-restore@$PROJECT.iam.gserviceaccount.com}
STARTUP=${DR_HQ_STARTUP_SCRIPT:-$T/hq-cloud-startup.sh}
HQD=${DR_HQ_DIR_NAME:-$(basename "$(dirname "$(facts_path DEFAULT_HQ_REPO_SEGMENTS)")")}
# On a cloud HQ VM the operator account is absent: use the VM's own service account (no --account · no impersonation).
IMP=${SA:+--impersonate-service-account=$SA}; gcloud auth list --format='value(account)' 2>/dev/null | grep -qx "$DR_GCP_ACCOUNT" || { DR_GCP_ACCOUNT=''; IMP=''; }
U=${GOLDEN_USER:-example_user}
G(){ gcloud ${DR_GCP_ACCOUNT:+--account=$DR_GCP_ACCOUNT} ${IMP} --project="$PROJECT" "$@" 2> >(grep -v -E 'service account impersonation|NumPy|increasing_the_tcp' >&2); }
IMAGE=latest; DRY=0; PROV=0; REPL=0; ROLE=hq; FINAL=; NAME=${DR_HQ_VM:-$(awk '$1=="cloud_target:"{print $2;exit}' "$T/../../graphs/policies/hq-dr-ladder.yaml")}; MT=${DR_HQ_MACHINE:-n4-highcpu-80}; DT=${DR_HQ_DISK_TYPE:-hyperdisk-balanced}; DS=${DR_HQ_DISK_GB:-500}
while [ $# -gt 0 ]; do case $1 in --image) IMAGE=$2; shift;; --dry-run) DRY=1;; --provision) PROV=1;; --role) ROLE=$2; shift;; --final-machine) FINAL=$2; shift;; --replace) REPL=1;; --name) NAME=$2; shift;; --machine) MT=$2; shift;; --disk-type) DT=$2; shift;; *) echo "모르는 인자 $1" >&2; exit 2;; esac; shift; done
json(){ printf '{"vm":"%s","tailnet":"%s","ready":%s,"boot_sec":%s,"image":"%s","project":"%s","machine":"%s","eln":"%s","note":"%s"}\n' "$NAME" "$1" "$2" "$3" "$IMG" "$PROJECT" "$MT" "${ELNV:-}" "$4"; }
gssh(){ G compute ssh "$NAME" --zone "$ZONE" --tunnel-through-iap --quiet --command "$*" 2>&1 | grep -v -E '^(WARNING|Using private|$)'; return ${PIPESTATUS[0]}; }
[[ "$NAME" =~ ^[a-z][a-z0-9-]*$ ]] || exit 2
T0=$(date +%s)
if [ "$IMAGE" = latest ]; then IMG=$(G compute images describe-from-family $FAMILY --format='value(name)' 2>/dev/null); else IMG=$IMAGE; fi
[ -n "$IMG" ] || { IMG=none; json none false 0 "no image (credential or empty family)"; exit 3; }
STATE=$(G compute instances describe "$NAME" --zone "$ZONE" --format='value(status)' 2>&1); STATE_RC=$?
if [ "$PROV:$REPL:$ROLE" = 1:1:hq ] && [ "$STATE_RC" != 0 ]; then
  if [[ "$STATE" == *"projects/$PROJECT/zones/$ZONE/instances/$NAME' was not found"* ]]; then STATE=''; else json pending false 0 "standby describe failed"; exit 1; fi
fi
[ "$STATE_RC" = 0 ] || STATE=''
if [ $DRY = 1 ]; then echo "DRY: state=${STATE:-absent} provision=$PROV replace=$REPL image=$IMG machine=$MT disk=$DT ${DS}GB"; json hq-cloud false 0 dry-run; exit 0; fi
if [ "$STATE" = RUNNING ] && [ $PROV = 1 ]; then json hq-cloud false 0 "refuse: $NAME is RUNNING (maybe the live HQ) — never replaced while running"; exit 5; fi
[ -s "$STARTUP" ] || { json hq-cloud false 0 "startup-script missing ($STARTUP)"; exit 1; }
TARGET=$NAME
JOIN=${DR_TAILNET_JOIN:-$T/hq-cloud-tailnet-join.sh}
PREP=$DR/tools/hq-cloud-host-prep.sh
boot_disk(){ G compute instances describe "$TARGET" --zone "$ZONE" --format='value(disks[0].source.basename())'; }
if [ "$PROV:$REPL:$ROLE" = 1:1:hq ]; then
  [ -x "$JOIN" ] && [ -x "$PREP" ] || { json pending false 0 "warm join or host preparation unavailable"; exit 1; }
  if [ -n "$STATE" ]; then
    [ "$STATE" = TERMINATED ] || { json pending false 0 "cannot verify stopped standby"; exit 1; }
    OLD=$(boot_disk) && [ -n "$OLD" ] || { json pending false 0 "cannot identify standby disk"; exit 1; }
    [ "$(G compute instances describe "$TARGET" --zone "$ZONE" --format='value(serviceAccounts[0].email)')" = "$VMSA" ] ||
      { json pending false 0 "standby restore identity mismatch"; exit 1; }
    NAME=$TARGET-stage-$(date +%s)-$$
    STATE=''
    ROLE=stage
  fi
elif [ -n "$STATE" ] && [ "$PROV:$REPL:$ROLE" = 1:1:worker ]; then
  G compute instances delete "$NAME" --zone "$ZONE" --delete-disks=all --quiet >/dev/null || exit 1
  STATE=''
fi
if [ -n "$STATE" ] && [ $PROV = 1 ]; then json hq-cloud false 0 "exists ($STATE) — use --replace"; exit 4; fi
MODE=create
# provision: a VM this run created and could not verify is deleted (never left RUNNING) so a rollback provision can run.
bad(){ json hq-cloud false "$1" "$2"; if [ $PROV = 1 ] && [ $MODE = create ]; then G compute instances delete $NAME --zone $ZONE --delete-disks=all --quiet >/dev/null 2>&1 || echo "warn: failed VM $NAME not deleted" >&2; fi; exit 1; }
if [ -n "$STATE" ]; then
  MODE=start; DISK=$(boot_disk); IMG=$(G compute disks describe "$DISK" --zone $ZONE --format='value(sourceImage.basename())' 2>/dev/null)
  # G4: a standby made before G4 lacks the startup-script · role attribute · hq-dr-restore SA, so a later start by dream could not
  # promote unattended. A stopped VM is brought up to date here; a RUNNING one that does not match is not ready (cannot change it live).
  CURSA=$(G compute instances describe $NAME --zone $ZONE --format='value(serviceAccounts[0].email)' 2>/dev/null) || { json hq-cloud false 0 "existing $NAME: describe failed"; exit 1; }
  if [ "$STATE" = RUNNING ]; then
    [ "$CURSA" = "$VMSA" ] || { json hq-cloud false 0 "existing $NAME RUNNING with SA $CURSA ≠ $VMSA — not updated while running"; exit 1; }
  else
    [ "$CURSA" = "$VMSA" ] || G compute instances set-service-account $NAME --zone $ZONE --service-account $VMSA --scopes cloud-platform --quiet >/dev/null \
      || { json hq-cloud false 0 "existing $NAME: set-service-account $VMSA failed"; exit 1; }
    G compute instances add-metadata $NAME --zone $ZONE --metadata elanous-role=hq-cloud-$ROLE,elanous-user=$U,elanous-hq-dir=$HQD --metadata-from-file startup-script=$STARTUP --quiet >/dev/null \
      || { json hq-cloud false 0 "existing $NAME: startup-script/role metadata update failed"; exit 1; }
  fi
  [ "$STATE" = RUNNING ] || G compute instances start $NAME --zone $ZONE --quiet >/dev/null || { json hq-cloud false $(( $(date +%s)-T0 )) "start failed"; exit 1; }
else
  G compute instances create $NAME --zone $ZONE --machine-type $MT --image $IMG --boot-disk-type $DT --boot-disk-size ${DS}GB \
    --service-account $VMSA --scopes cloud-platform --labels role=hq-cloud-$ROLE,owner=guardian,cell=dr-cloud-promote,keep-stopped=true \
    --metadata enable-oslogin=FALSE,elanous-role=hq-cloud-$ROLE,elanous-user=$U,elanous-hq-dir=$HQD --metadata-from-file startup-script=$STARTUP --quiet >/dev/null \
    || { json hq-cloud false $(( $(date +%s)-T0 )) "create failed"; exit 1; }
  # the observer (gcp-dream) may start this one instance only: custom role hqCloudStarter (compute.instances.start/get) bound on it
  STARTER=${DR_STARTER_SA:-hq-cloud-starter@$PROJECT.iam.gserviceaccount.com}
  [ "$NAME" != "$TARGET" ] || G compute instances add-iam-policy-binding $NAME --zone $ZONE --member=serviceAccount:$STARTER --role=projects/$PROJECT/roles/hqCloudStarter --quiet >/dev/null 2>&1 || echo "warn: starter binding failed ($STARTER)" >&2
fi
ok=0; for i in $(seq 1 40); do gssh 'echo SSH-OK' 2>/dev/null | grep -q SSH-OK && { ok=1; break; }; sleep 8; done
[ $ok = 1 ] || bad $(( $(date +%s)-T0 )) "ssh not ready"
BOOT=$(( $(date +%s)-T0 ))
# Each readiness condition is checked: a failed uid fix · missing eln · failed tailnet join is «not ready» (rc 1), never ready:true.
gssh "sudo bash -c 'u=\$(id -u $U); g=\$(id -g $U); { [ \"\$(stat -c %u /home/$U)\" = \"\$u\" ] || chown -R \$u:\$g /home/$U; } && loginctl enable-linger $U && hostnamectl set-hostname $NAME'" >/dev/null \
  || bad $BOOT "uid fix / linger failed"
ELNV=$(gssh "sudo -u $U -H bash -lc 'export PATH=\$HOME/.bun/bin:\$HOME/.local/bin:\$PATH; eln --version'" | grep -E '^[0-9]+\.[0-9]+\.[0-9]+[^ ]* [^ ]+ [0-9a-f]{12,40}$' | tail -1 | awk '{print $3}' | cut -c1-12)   # only a real «version build sha» line counts (stderr is merged)
# DR-GOLDEN-DAILY-REVIVE: the join hook is required, not optional — a re-provisioned standby from a sanitized image is off the tailnet
# and has no ssh key to dream until the hook restores both and proves the decision pull path (hq-cloud-tailnet-join.sh).
if [ ! -x "$JOIN" ]; then TN=join-missing
elif DR_JOIN_TARGET=$TARGET DR_JOIN_PROJECT=$PROJECT DR_JOIN_ZONE=$ZONE DR_JOIN_USER=$U DR_JOIN_HQD=$HQD DR_JOIN_ACCOUNT=$DR_GCP_ACCOUNT DR_JOIN_IMP=$IMP "$JOIN" "$NAME" >/dev/null 2>&1; then TN=hq-cloud
else TN=join-failed; fi
if [ $PROV = 1 ]; then
  [ -n "$ELNV" ] || bad $BOOT "provision: eln missing — failed VM deleted"
  # a warm standby that cannot rejoin the tailnet and pull a decision is no standby (the unattended move would fail at boot)
  [ "$TN" = hq-cloud ] || bad $BOOT "provision: tailnet $TN — failed VM deleted"
  if [ "$NAME" != "$TARGET" ] || [ "$PROV:$REPL:$ROLE" = 1:1:hq ]; then
    # The host hook installs the arbiter key. Never relay its output (may contain lease data).
    "$PREP" "$NAME" >/dev/null 2>&1 && ready=$("$PREP" "$NAME" --check 2>/dev/null) &&
      grep -Eq '^ready([[:space:]]|$)' <<<"$ready" || bad "$BOOT" "warm host preparation failed"
    poll=$(gssh "sudo DR_STARTUP_ROLE=hq-cloud-hq DR_STARTUP_PROBE=1 DR_STARTUP_RUN=false /usr/local/bin/hq-cloud-startup.sh") &&
      grep -Fq '"outcome":"pull-ok"' <<<"$poll" || bad "$BOOT" "warm decision pull failed"
    gssh "sudo hostnamectl set-hostname $TARGET" >/dev/null || bad "$BOOT" "warm hostname failed"
  fi
  G compute instances stop $NAME --zone $ZONE --quiet >/dev/null || bad $BOOT "provision: stop failed"
  # --final-machine: provision small (fits today's vCPU quota), then resize while STOPPED — a stopped VM holds no vCPU quota;
  # the quota is checked again at start (promotion) — 12-13 regional quota 100 < 208.
  if [ -n "$FINAL" ] && [ "$NAME" = "$TARGET" ]; then G compute instances set-machine-type "$NAME" --zone "$ZONE" --machine-type "$FINAL" --quiet >/dev/null || { json hq-cloud false "$BOOT" "provision: resize to $FINAL failed"; exit 1; }; MT=$FINAL; fi
  if [ "$NAME" != "$TARGET" ]; then
    NEW=$NAME
    G compute instances delete "$NEW" --zone "$ZONE" --keep-disks=boot --quiet >/dev/null || { json stopped false "$BOOT" "candidate release failed"; exit 1; }
    NAME=$TARGET
    discard(){ G compute disks delete "$NEW" --zone "$ZONE" --quiet >/dev/null || echo "warn: candidate disk retained" >&2; json stopped false "$BOOT" "$1"; exit 1; }
    [ "$(G compute disks describe "$NEW" --zone "$ZONE" --format='value(sourceImage.basename())')" = "$IMG" ] || discard "candidate image mismatch"
    [ "$(G compute instances describe "$NAME" --zone "$ZONE" --format='value(status)')" = TERMINATED ] &&
      [ "$(boot_disk)" = "$OLD" ] || discard "standby changed during preparation"
    if [ -n "$FINAL" ]; then
      G compute instances set-machine-type "$NAME" --zone "$ZONE" --machine-type "$FINAL" --quiet >/dev/null || discard "standby resize failed"
      [ "$(G compute instances describe "$NAME" --zone "$ZONE" --format='value(machineType.basename())')" = "$FINAL" ] || discard "standby resize verification failed"
      MT=$FINAL
    fi
    G compute instances add-metadata "$NAME" --zone "$ZONE" --metadata "elanous-role=hq-cloud-hq,elanous-user=$U,elanous-hq-dir=$HQD" --metadata-from-file "startup-script=$STARTUP" --quiet >/dev/null || discard "startup metadata update failed"
    G compute instances detach-disk "$NAME" --disk="$OLD" --zone "$ZONE" --quiet >/dev/null || discard "standby detach failed"
    attach(){ G compute instances attach-disk "$NAME" --disk="$1" --boot --zone "$ZONE" --quiet >/dev/null; }
    if ! attach "$NEW"; then
      attach "$OLD" || { json stopped false "$BOOT" "rollback failed: original disk $OLD retained"; exit 1; }
      discard "attach failed: original disk restored"
    fi
    [ "$(boot_disk)" = "$NEW" ] || { json stopped false "$BOOT" "disk verification failed: original disk $OLD retained"; exit 1; }
    G compute disks delete "$OLD" --zone "$ZONE" --quiet >/dev/null || echo "warn: previous disk retained" >&2
  fi
  json stopped true $BOOT "provisioned+stopped (warm standby) total_sec=$(( $(date +%s)-T0 ))"; exit 0
fi
[ -n "$ELNV" ] || { json "$TN" false $BOOT "mode=$MODE eln missing"; exit 1; }
[ "$TN" = hq-cloud ] || { json "$TN" false $BOOT "mode=$MODE tailnet $TN"; exit 1; }
json "$TN" true $BOOT "mode=$MODE ready=eln-ok total_sec=$(( $(date +%s)-T0 ))"
