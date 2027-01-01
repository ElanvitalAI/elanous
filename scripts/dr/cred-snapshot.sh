#!/usr/bin/env bash
# cred-snapshot.sh — 크레덴셜·설정 묶음을 age 로 종단 암호화해 GCS(dual-region) ⊕ 대기 호스트에 싣는다. 값 출력 0.
# cell: DR-CREDENTIAL-VAULT (0.4.14 · P0 · GUARDIAN) · expires: 제품 CLI `eln secret dr snapshot` 착지 때 은퇴(칸 FU)
# 쓰임: cred-snapshot.sh [--class cred|config|all] [--force] [--no-upload] [--out <dir>] [--dry-run]
#  · 바뀐 것이 없고(경로+sha8 지문 같음) 24h 안이면 건너뜀(rc 0 · "unchanged") — 30분 트리거 cred-vault-sync(cred-watch.sh)가 부른다.
#  · 실패 = 실패(POST-LAND-CORE-45959): GCS 한 곳이라도 실패(rc 6) 또는 대기 호스트 거울 실패(rc 8 · 재시도 CRED_MIRROR_TRIES 뒤)면
#    rc≠0 · 원장 rc 칸 ⊕ "ok":false · 마지막 성공 지문(cred-state/last-*)은 갱신하지 않는다 → 다음 30분 실행이 다시 싣는다.
#    거울은 크기 확인 뒤에만 bundle 로 옮기고 MANIFEST·LATEST 를 바꾼다(잘린 전송이 LATEST 가 되지 않는다).
#  · 판 id = KST 초 ⊕ 임의 6 hex(POST-LAND-CORE-45959-FU) — 같은 분에 두 번 돌아도 LATEST 가 가리키는 판을 덮지 않는다.
#    올리는 순서는 GCS·거울 모두 bundle → MANIFEST → LATEST(마지막 · 원자 교체). 중간 실패면 LATEST 는 옛 판 그대로.
#  · 받는 쪽 두 명: HQ 자동 복원 키(GSM HQ_CRED_AGE_IDENTITY) ⊕ 대표 복구 키(금고 HQ_CRED_CROWN_RECOVERY_IDENTITY · 대표 오프라인 사본).
#  · 끝 줄 JSON 영수. 원장 cred-ledger.tsv.
set -uo pipefail
T="$(cd "$(dirname "$0")" && pwd)"; D="${CRED_STATE_DIR:-$(cd "$T/.." && pwd)}"
SPEC="${CRED_SPEC:-$D/cred-spec.tsv}"; [ -f "$SPEC" ] || SPEC="$T/cred-spec.tsv"; LEDGER="$D/cred-ledger.tsv"; STATE="$D/cred-state"
[ -f "$D/cred.env" ] && . "$D/cred.env"
[ -n "${CRED_PRE_ENV:-}" ] && [ -r "$CRED_PRE_ENV" ] && . "$CRED_PRE_ENV"  # 운영 자격 훅(예: 자동화 SA env) · 실패하면 아무것도 안 바꿈
BUCKETS="${CRED_BUCKETS:-${CRED_BUCKET:-gs://elanous-ops-hq-cred}}"
GACCT="${CRED_GCP_ACCOUNT:-}"
MIRROR_HOST="${CRED_MIRROR_HOST:-}"
MIRROR_TRIES="${CRED_MIRROR_TRIES:-2}"; MIRROR_RETRY_SEC="${CRED_MIRROR_RETRY_SEC:-5}"
CLASS=all FORCE=0 UPLOAD=1 OUT="" DRY=0
while [ $# -gt 0 ]; do case "$1" in
  --class) CLASS="$2"; shift;; --force) FORCE=1;; --no-upload) UPLOAD=0;; --out) OUT="$2"; shift;; --dry-run) DRY=1;;
  *) echo "unknown arg $1" >&2; exit 2;; esac; shift; done
mkdir -p "$STATE"; chmod 700 "$STATE"
# Both writers must compare and publish under the same lock. The owner record lets a later
# process reclaim only a lock from this host whose process is definitely gone. mkdir is the
# atomic creator; an owner-less directory remains busy rather than being guessed stale.
LOCK="$STATE/snapshot.lock"
LOCK_OWNED=0
if mkdir "$LOCK" 2>/dev/null; then
  LOCK_OWNED=1
  printf '%s\n' "$$" > "$LOCK/pid"
  printf '%s\n' "$(hostname -s)" > "$LOCK/host"
else
  owner_pid=$(cat "$LOCK/pid" 2>/dev/null || true)
  owner_host=$(cat "$LOCK/host" 2>/dev/null || true)
  case "$owner_pid" in
    ''|*[!0-9]*) owner_pid=0;;
  esac
  if [ "$owner_pid" -gt 0 ] && [ "$owner_host" = "$(hostname -s)" ] && ! kill -0 "$owner_pid" 2>/dev/null; then
    # rename(2) is the one-winner handoff: concurrent reclaimers cannot both take this lock.
    stale="$LOCK.stale-dead-owner.$$"
    if mv "$LOCK" "$stale" 2>/dev/null && mkdir "$LOCK" 2>/dev/null; then
      LOCK_OWNED=1
      printf '%s\n' "$$" > "$LOCK/pid"
      printf '%s\n' "$(hostname -s)" > "$LOCK/host"
      rm -rf "$stale"
    else
      rm -rf "$stale"
      echo '{"ok":false,"error":"snapshot-busy","rc":10}'
      exit 10
    fi
  else
    echo '{"ok":false,"error":"snapshot-busy","rc":10}'
    exit 10
  fi
fi
cleanup_lock() {
  if [ "$LOCK_OWNED" = 1 ] && [ -f "$LOCK/pid" ] && [ "$(cat "$LOCK/pid" 2>/dev/null || true)" = "$$" ]; then
    rm -rf "$LOCK"
  fi
}
trap cleanup_lock EXIT
[ -f "$LEDGER" ] || printf 'ts_kst\tclass\tid\tfiles\tbytes\tsec\trc\tdigest8\tgcs\tmirror\tnote\n' > "$LEDGER"
command -v age >/dev/null && command -v zstd >/dev/null || { echo '{"ok":false,"error":"age/zstd missing"}'; exit 3; }
R_HQ="$D/cred-recipient-hq.txt"; R_CROWN="$D/cred-recipient-crown.txt"
[ -s "$R_HQ" ] && [ -s "$R_CROWN" ] || { echo '{"ok":false,"error":"recipient files missing"}'; exit 3; }
g(){ if [ -n "$GACCT" ]; then gcloud --account "$GACCT" "$@"; else gcloud "$@"; fi; }
# On macOS use the current user's launchd audit session, including from background triggers.
keychain_security(){
  if [ "$(uname -s)" = Darwin ]; then launchctl asuser "$(id -u)" security "$@"; else security "$@"; fi
}
# 대기 호스트 거울 한 번: 임시 이름으로 받고 → 크기가 같을 때만 bundle 로 옮김 → MANIFEST → LATEST(원자 교체) → 옛 판 정리(정리 실패만 무시).
mirror_once(){ # $1 cls $2 id $3 enc $4 manifest $5 bytes
  local v="~/.elanous-cred-vault/$1" tmp="bundle.tar.zst.age.tmp.$$"
  ssh -o BatchMode=yes -o ConnectTimeout=8 "$MIRROR_HOST" "umask 077; mkdir -p $v/$2 && cat > $v/$2/$tmp && [ \"\$(wc -c < $v/$2/$tmp | tr -d ' ')\" = '$5' ] && mv $v/$2/$tmp $v/$2/bundle.tar.zst.age || { rm -f $v/$2/$tmp; exit 1; }" < "$3" || return 1
  ssh -o BatchMode=yes -o ConnectTimeout=8 "$MIRROR_HOST" "umask 077; cat > $v/$2/MANIFEST.json.tmp && mv $v/$2/MANIFEST.json.tmp $v/$2/MANIFEST.json && echo $2 > $v/LATEST.tmp && mv $v/LATEST.tmp $v/LATEST && { ls -1d $v/2* | sort -r | tail -n +7 | grep -v '/$2\$' | xargs rm -rf 2>/dev/null || true; }" < "$4" || return 1
}

run_class(){ # $1 = cred|config
  local cls="$1" t0 ts id stage list man files bytes dig last rc=0 gcs=skip mir=skip note=""
  t0=$(date +%s); ts=$(TZ=Asia/Seoul date +%Y%m%d-%H%M); id="$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S)-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')"
  stage=$(mktemp -d "${TMPDIR:-/tmp}/credsnap.XXXXXX"); chmod 700 "$stage"
  list="$stage/files.txt"; man="$stage/manifest.tsv"; : > "$list"; : > "$man"
  python3 "$T/cred-enum.py" "$SPEC" "$cls" "$list" "$man" || { rm -rf "$stage"; echo "{\"class\":\"$cls\",\"rc\":7}"; return 7; }
  # macOS 키체인 항목(값은 파이프로만 · 화면 0)
  if [ "$cls" = cred ] && [ -z "${CRED_NO_KEYCHAIN:-}" ] && command -v security >/dev/null; then
    mkdir -p "$stage/root/.dr-keychain"; chmod 700 "$stage/root/.dr-keychain"
    # Claude Code 키체인 항목 전부(서비스 «Claude Code-credentials*» × 계정) — 파일 이름 = 서비스__계정해시8
    keychain_security dump-keychain 2>/dev/null | awk '/"svce"<blob>="Claude Code-credentials/{sv=$0; sub(/.*"svce"<blob>="/,"",sv); sub(/"$/,"",sv)} /"acct"<blob>=/{ac=$0; sub(/.*"acct"<blob>="/,"",ac); sub(/"$/,"",ac)} /^keychain:/{if(sv!="")print sv"\t"ac; sv="";ac=""} END{if(sv!="")print sv"\t"ac}' | sort -u > "$stage/kc.list"
    kn=0
    while IFS=$'\t' read -r sv ac; do
      [ -n "$sv" ] || continue
      fn="$(printf '%s' "$sv" | tr ' ' '_')__$(printf '%s' "$ac" | shasum -a 256 | cut -c1-8).json"
      kf="$stage/root/.dr-keychain/$fn"
      if keychain_security find-generic-password -s "$sv" -a "$ac" -w > "$kf" 2>/dev/null && [ -s "$kf" ]; then
        chmod 600 "$kf"; kn=$((kn+1))
        printf 'claude-default\t.dr-keychain/%s\t%s\t%s\t%s\n' "$fn" "$(stat -f %z "$kf")" "$(date +%s)" "$(shasum -a 256 "$kf" | cut -c1-8)" >> "$man"
      else rm -f "$kf"; fi
    done < "$stage/kc.list"
    [ "$kn" -gt 0 ] || note="keychain-claude-missing"
  fi
  sort -u -o "$list" "$list"; sort -t$'\t' -k2,2 -u -o "$man" "$man"
  files=$(wc -l < "$man" | tr -d ' ')
  # Fail before publishing if an entry shrinks without individually named, reasoned removals.
  echo '[]' > "$stage/removals.json"
  if [ -e "$STATE/last-$cls.manifest.json" ] && ! python3 - "$STATE/last-$cls.manifest.json" "$man" "$STATE/approved-removals.json" "$stage/removals.json" <<'PY'
import collections, json, os, sys
try:
    with open(sys.argv[1], encoding='utf-8') as f:
        previous = json.load(f)
    entries, old_files = previous['entries'], previous['files']
    if not isinstance(entries, dict) or not isinstance(old_files, list):
        raise ValueError('invalid manifest')
    old = collections.Counter((row['entry'], row['path']) for row in old_files)
    if any(not isinstance(e, str) or not isinstance(p, str) or n != 1 for (e, p), n in old.items()):
        raise ValueError('invalid files')
    old_counts = collections.Counter(e for e, p in old)
    if set(old_counts) != set(entries):
        raise ValueError('invalid entries')
    current = set()
    with open(sys.argv[2], encoding='utf-8') as f:
        for line in f:
            fields = line.rstrip('\n').split('\t')
            if len(fields) != 5:
                raise ValueError('invalid row')
            current.add((fields[0], fields[1]))
    approvals = []
    if os.path.exists(sys.argv[3]):
        with open(sys.argv[3], encoding='utf-8') as f:
            approval_file = json.load(f)
        if not isinstance(approval_file, dict):
            raise ValueError('invalid approval file')
        if approval_file.get('baseline_id') == previous.get('id') and isinstance(previous.get('id'), str):
            approvals = approval_file['removals']
    if not isinstance(approvals, list):
        raise ValueError('invalid approvals')
    approved = {}
    for row in approvals:
        e, p, reason = row['entry'], row['path'], row['reason']
        if not all(isinstance(x, str) and x.strip() for x in (e, p, reason)) or (e, p) in approved:
            raise ValueError('invalid approval')
        approved[e, p] = {'entry': e, 'path': p, 'reason': reason.strip()}
    applied = {}
    def check_group(previous_keys, current_keys):
        missing = previous_keys - current_keys
        required = max(0, len(previous_keys) - len(current_keys))
        authorized = missing.intersection(approved)
        if len(authorized) < required:
            raise ValueError('partial bundle')
        for key in sorted(authorized):
            applied[key] = approved[key]
    for name, entry in entries.items():
        n = entry['files']
        if not isinstance(name, str) or type(n) is not int or n < 0 or old_counts[name] != n:
            raise ValueError('invalid counts')
        check_group({key for key in old if key[0] == name}, {key for key in current if key[0] == name})
        check_group({key for key in old if key[0] == name and key[1].startswith('.dr-keychain/')},
                    {key for key in current if key[0] == name and key[1].startswith('.dr-keychain/')})
    with open(sys.argv[4], 'w', encoding='utf-8') as f:
        json.dump(list(applied.values()), f, ensure_ascii=False)
except (OSError, ValueError, KeyError, TypeError):
    sys.exit(1)
PY
  then
    printf '%s\t%s\t%s\t%s\t0\t%s\t9\t-\tskip\tskip\tpartial-bundle\n' "$ts" "$cls" "$id" "$files" "$(( $(date +%s)-t0 ))" >> "$LEDGER"
    rm -rf "$stage"
    echo "{\"class\":\"$cls\",\"error\":\"partial-bundle\",\"rc\":9}"
    return 9
  fi
  dig=$(cut -f2,5 "$man" | shasum -a 256 | cut -c1-8)
  # Local-only previews must not suppress or replace a later published snapshot.
  local fingerprint="$STATE/last-$cls"
  if [ "$UPLOAD" = 0 ] && [ -z "$MIRROR_HOST" ]; then fingerprint="$STATE/preview-$cls"; fi
  last=$(cat "$fingerprint.digest" 2>/dev/null || true); lastts=$(cat "$fingerprint.epoch" 2>/dev/null || echo 0)
  if [ "$FORCE" = 0 ] && [ "$dig" = "$last" ] && [ $(( $(date +%s) - lastts )) -lt 86400 ]; then
    rm -rf "$stage"
    printf '%s\t%s\t%s\t%s\t0\t%s\t0\t%s\tunchanged\tskip\t%s\n' "$ts" "$cls" "-" "$files" "$(( $(date +%s)-t0 ))" "$dig" "$note" >> "$LEDGER"
    echo "{\"class\":\"$cls\",\"changed\":false,\"digest8\":\"$dig\",\"files\":$files}"; return 0
  fi
  if [ "$DRY" = 1 ]; then
    cut -f1 "$man" | sort | uniq -c | awk '{printf "  %-22s %s files\n",$2,$1}' >&2
    rm -rf "$stage"; echo "{\"class\":\"$cls\",\"dry_run\":true,\"files\":$files,\"digest8\":\"$dig\"}"; return 0
  fi
  local enc="$stage/bundle.tar.zst.age"
  # 두 뿌리: HOME 경로 목록 ⊕ 단계 폴더(키체인)
  ( cd "$HOME" && tar --no-xattrs -cf - -T "$list" 2>/dev/null; ) > "$stage/a.tar" || rc=4
  if [ -d "$stage/root/.dr-keychain" ] && [ -n "$(ls -A "$stage/root/.dr-keychain")" ]; then
    ( cd "$stage/root" && tar -rf "$stage/a.tar" .dr-keychain ) || rc=4
  fi
  zstd -q -"$( [ "$cls" = cred ] && echo 19 || echo 6 )" -T0 -c "$stage/a.tar" | age -R "$R_HQ" -R "$R_CROWN" -o "$enc" || rc=5
  rm -P "$stage/a.tar" 2>/dev/null || rm -f "$stage/a.tar"; rm -rf "$stage/root"
  built=0; [ "$rc" = 0 ] && built=1
  bytes=$(wc -c < "$enc" 2>/dev/null | tr -d ' '); bytes=${bytes:-0}
  python3 - "$man" "$stage/MANIFEST.json" "$cls" "$id" "$dig" "$(hostname -s)" "$stage/removals.json" <<'PY'
import json,sys
man,out,cls,id_,dig,host,removals=sys.argv[1:]
rows=[l.rstrip('\n').split('\t') for l in open(man) if l.strip()]
ent={}
for e,p,sz,mt,s8 in rows:
    x=ent.setdefault(e,{"files":0,"newest_mtime":0}); x["files"]+=1; x["newest_mtime"]=max(x["newest_mtime"],int(mt))
json.dump({"kind":cls,"id":id_,"host":host,"digest8":dig,"entries":ent,
           "removals":json.load(open(removals)),
           "files":[{"entry":e,"path":p,"size":int(sz),"mtime":int(mt),"sha8":s8} for e,p,sz,mt,s8 in rows]},
          open(out,"w"),ensure_ascii=False,indent=1)
PY
  if [ "$rc" = 0 ] && [ -n "$OUT" ]; then mkdir -p "$OUT/$cls/$id"; cp "$enc" "$stage/MANIFEST.json" "$OUT/$cls/$id/"; fi
  if [ "$rc" = 0 ] && [ "$UPLOAD" = 1 ]; then
    printf '{"id":"%s","updated_kst":"%s","digest8":"%s","host":"%s"}\n' "$id" "$(TZ=Asia/Seoul date '+%F %T')" "$dig" "$(hostname -s)" > "$stage/LATEST.json"
    gcs=""; for BUCKET in $BUCKETS; do
      # 새 판 폴더에 bundle → MANIFEST → (둘 다 성공했을 때만) LATEST — 앞 단계가 실패하면 LATEST 는 옛 판을 가리킨 채 남는다
      if g storage cp -q "$enc" "$BUCKET/$cls/$id/bundle.tar.zst.age" >/dev/null 2>&1 \
         && g storage cp -q "$stage/MANIFEST.json" "$BUCKET/$cls/$id/MANIFEST.json" >/dev/null 2>&1 \
         && g storage cp -q "$stage/LATEST.json" "$BUCKET/$cls/LATEST.json" >/dev/null 2>&1; then gcs="${gcs}ok,"; else gcs="${gcs}fail,"; rc=6; fi
    done; gcs="${gcs%,}"
  fi
  # 거울은 GCS 가 실패해도 시도한다(그때는 유일한 새 사본) · 묶음을 못 만들었으면(rc 4·5) 보낼 것이 없다.
  if [ "$built" = 1 ] && [ -n "$MIRROR_HOST" ]; then
    mir=fail; n=0
    while [ "$n" -lt "$MIRROR_TRIES" ]; do
      n=$((n+1))
      if mirror_once "$cls" "$id" "$enc" "$stage/MANIFEST.json" "$bytes"; then mir=ok; break; fi
      [ "$n" -lt "$MIRROR_TRIES" ] && sleep "$MIRROR_RETRY_SEC"
    done
    [ "$mir" = ok ] || { [ "$rc" = 0 ] && rc=8; note="${note:+$note,}mirror-fail-after-$n"; }
  fi
  # Any destination that advances LATEST becomes the new safety baseline, even if another destination failed.
  if [[ ",$gcs," == *,ok,* ]] || [ "$mir" = ok ]; then
    cp "$stage/MANIFEST.json" "$STATE/last-$cls.manifest.json"
  fi
  # The deduplication fingerprint advances only after all configured destinations succeed.
  if [ "$rc" = 0 ] && { [[ ",$gcs," == *,ok,* ]] || [ "$mir" = ok ] || { [ "$UPLOAD" = 0 ] && [ -z "$MIRROR_HOST" ]; }; }; then
    echo "$dig" > "$fingerprint.digest"; date +%s > "$fingerprint.epoch"
  fi
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$ts" "$cls" "$id" "$files" "$bytes" "$(( $(date +%s)-t0 ))" "$rc" "$dig" "$gcs" "$mir" "$note" >> "$LEDGER"
  rm -rf "$stage"
  echo "{\"class\":\"$cls\",\"changed\":true,\"id\":\"$id\",\"files\":$files,\"bytes\":$bytes,\"digest8\":\"$dig\",\"gcs\":\"$gcs\",\"mirror\":\"$mir\",\"rc\":$rc}"
  return $rc
}
RC=0; OUTJ=()
for c in cred config; do
  [ "$CLASS" = all ] || [ "$CLASS" = "$c" ] || continue
  j=$(run_class "$c") || RC=$?; OUTJ+=("$j")
done
printf '{"ok":%s,"results":[%s]}\n' "$([ $RC = 0 ] && echo true || echo false)" "$(IFS=,; echo "${OUTJ[*]}")"
exit $RC
