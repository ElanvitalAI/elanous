#!/bin/bash
# cell: DR-GOLDEN-IMAGE(0.4.14 · P0) · owner(A): GUARDIAN · 작성 OP DR 손(가) 12-13 · expires: 2026-12-31
# hq-cloud-down.sh --vm <name> [--stop|--keep-disk] [--dry-run] — 복귀 끝난 뒤: 웜 대기 hq-cloud 는 --stop(정지로 되돌림 · 사양 12-13) ·
# 그 밖의 DR VM(리허설·옛 이름)은 삭제(잔재 0 · 대표 12-05 «정리된 머신 즉시 삭제»).
# 거부: 이름이 hq-cloud-* / elanous-hq-dr-* / elanous-hq-golden-* 가 아니면 · 보호 VM(dream·members·relay). --keep-disk 는 디스크를 남기고
# 사유 행을 원장에 쓴다(3일 안에 이미지 뒤 삭제는 GUARDIAN 일일 정리 몫).
set -u
T=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# HQ paths come from resource facts (src/kit/resource-facts/defaults.ts) — no path literal here.
facts_path(){ K=$1 bun -e "const d=await import('$T/../../src/kit/resource-facts/defaults.ts'); const {join}=await import('node:path'); const {homedir}=await import('node:os'); console.log(join(homedir(), ...d[process.env.K]))"; }
SEAT=${ELANOUS_SEAT_STATE:-}; [ -n "$SEAT" ] || [ -n "${DR_DIR:-}" ] || SEAT=$(facts_path DEFAULT_SEAT_STATE_SEGMENTS)
DR=${DR_DIR:-$SEAT/OP/dr-1213}
PROJECT=${DR_GCP_PROJECT:-example-project}; ZONE=${DR_GCP_ZONE:-asia-northeast3-a}
SA=${DR_GCP_SA:-elanous-ops-automation@example-project.iam.gserviceaccount.com}; : "${DR_GCP_ACCOUNT:=user-email}"
# On a cloud HQ VM the operator account is absent: use the VM's own service account (no --account · no impersonation).
IMP=${SA:+--impersonate-service-account=$SA}; gcloud auth list --format='value(account)' 2>/dev/null | grep -qx "$DR_GCP_ACCOUNT" || { DR_GCP_ACCOUNT=''; IMP=''; }
G(){ gcloud ${DR_GCP_ACCOUNT:+--account=$DR_GCP_ACCOUNT} ${IMP} --project="$PROJECT" "$@" 2> >(grep -v -E 'service account impersonation' >&2); }
GQ(){ gcloud ${DR_GCP_ACCOUNT:+--account=$DR_GCP_ACCOUNT} ${IMP} --project="$PROJECT" "$@"; }   # stderr kept whole (not-found vs credential error)
VM=''; KEEP=0; DRY=0; STOP=0
while [ $# -gt 0 ]; do case $1 in --vm) VM=$2; shift;; --keep-disk) KEEP=1;; --stop) STOP=1;; --delete) STOP=0;; --dry-run) DRY=1;; *) echo "모르는 인자 $1" >&2; exit 2;; esac; shift; done
[[ $VM =~ ^(hq-cloud($|-)|elanous-hq-dr-|elanous-hq-golden-) ]] || { echo "거부: $VM 은 DR 이 만든 이름이 아니다"; exit 2; }
[[ $VM =~ ^(elanous-dream|elanous-members|relay-edge-seoul-1)$ ]] && { echo "거부: 보호 VM"; exit 2; }
if [ $STOP = 1 ]; then [ $DRY = 1 ] && { echo "DRY: instances stop $VM"; exit 0; }; t=$(date +%s); G compute instances stop $VM --zone $ZONE --quiet >/dev/null; rc=$?; echo "{\"vm\":\"$VM\",\"stopped\":$([ $rc = 0 ] && echo true || echo false),\"sec\":$(( $(date +%s)-t ))}"; exit $rc; fi
DISKS=$([ $KEEP = 1 ] && echo --keep-disks=boot || echo --delete-disks=all)
if [ $DRY = 1 ]; then echo "DRY: instances delete $VM --zone $ZONE $DISKS"; exit 0; fi
t=$(date +%s); G compute instances delete $VM --zone $ZONE $DISKS --quiet >/dev/null; rc=$?
mkdir -p $DR/evidence; printf '%s\tdown\t%s\t%s\trc=%s\t%ss\n' "$(TZ=Asia/Seoul date '+%F %T')" "$VM" "$DISKS" "$rc" "$(( $(date +%s)-t ))" >> $DR/evidence/vm-lifecycle.tsv
# deleted:true only when the VM is confirmed absent (not-found). A describe that fails for another reason (credential ·
# network) is «unknown», never «deleted».
err=$(GQ compute instances describe $VM --zone $ZONE --format='value(name)' 2>&1 >/dev/null); drc=$?
[ $drc = 0 ] && { echo "{\"vm\":\"$VM\",\"deleted\":false,\"delete_rc\":$rc}"; exit 1; }
echo "$err" | grep -qiE 'was not found|notFound|not found' || { echo "{\"vm\":\"$VM\",\"deleted\":null,\"delete_rc\":$rc,\"error\":\"existence unknown (describe failed)\"}"; exit 1; }
echo "{\"vm\":\"$VM\",\"deleted\":true,\"disk_kept\":$([ $KEEP = 1 ] && echo true || echo false),\"sec\":$(( $(date +%s)-t ))}"
