#!/usr/bin/env bash
# cred-restore.sh — 금고 묶음(age) → 대상 HOME 에 크레덴셜·설정 복원. 값 출력 0 · 끝 줄 JSON 영수.
# cell: DR-CREDENTIAL-VAULT (0.4.14 · P0 · GUARDIAN) · expires: 제품 CLI `eln secret dr restore` 착지 때 은퇴(칸 FU)
# 쓰임:
#   cred-restore.sh --home <dir> [--class cred|config|all] [--id latest|<id>]
#                   [--source gcs|mirror:<host>|dir:<path>] [--identity gsm|vault|file:<path>|env]
#                   [--only <entry,entry>] [--skip-owner] [--dry-run]
#  · --identity gsm  : GSM HQ_CRED_AGE_IDENTITY(클라우드 본부 VM 은 SA hq-dr-restore 로 읽음)
#  · --identity vault: 이 호스트 eln 금고 HQ_CRED_AGE_IDENTITY · env: $CRED_AGE_IDENTITY(대표 복구 키를 붙여넣을 때)
#  · --skip-owner    : OAuth refresh 주인 사본(bundle-owner ⊕ keychain = Claude 키체인 refresh)은 펼치지 않는다 — 원 주인이 살아 있을 때(리허설) 필수.
#  · --target-host    : 원격의 실제 HOME 에 복원 — 기본 --skip-owner 켬(주인 사본은 --with-owner 로만) · 덮을 파일은 지우지 않고 <파일>.pre-dr-restore-<ts>[-n] 로 옮긴다 · 실패면 rc≠0.
#                       도구 전송 실패 = 즉시 rc≠0(옛 도구로 돌지 않음) · 고른 --id 를 원격에 그대로 넘기고, 원격 영수의 판 id 가 다르면 실패.
#  · --source gcs     : CRED_SOURCES 의 버킷을 차례로 — 첫 버킷(키를 읽은 곳)이 불통·판 없음이면 다음 버킷의 같은 판(또는 그 버킷 LATEST).
#    ⚠️ 원 주인이 살아 있는데 refresh 사본을 «쓰면» 한쪽이 폐기된다(10-16 token_revoked). 펼치기만 하고 실행은 하지 않는 리허설은 허용.
#  · macOS 경로 → 리눅스: Library/Application Support/<x> → .local/share/<x> · 키체인 단계 파일 → .claude/.credentials.json 병합.
set -uo pipefail
T="$(cd "$(dirname "$0")" && pwd)"; D="${CRED_STATE_DIR:-$(cd "$T/.." && pwd)}"
SPEC="${CRED_SPEC:-$D/cred-spec.tsv}"; [ -f "$SPEC" ] || SPEC="$T/cred-spec.tsv"
[ -f "$D/cred.env" ] && . "$D/cred.env"
[ -n "${CRED_PRE_ENV:-}" ] && [ -r "$CRED_PRE_ENV" ] && . "$CRED_PRE_ENV"  # 운영 자격 훅(예: 자동화 SA env) · 실패하면 아무것도 안 바꿈
SOURCES="${CRED_SOURCES:-elanous-ops=gs://elanous-ops-hq-cred}"; BUCKET=""; PROJECT=""; GACCT="${CRED_GCP_ACCOUNT:-}"
H="" CLASS=all ID=latest SRC=gcs IDN=gsm ONLY="" SKIPOWN=0 DRY=0 TH="" SET="" WITHOWN=0
while [ $# -gt 0 ]; do case "$1" in
  --home) H="$2"; shift;; --class) CLASS="$2"; shift;; --id) ID="$2"; shift;; --source) SRC="$2"; shift;;
  --identity) IDN="$2"; shift;; --only) ONLY="$2"; shift;; --skip-owner) SKIPOWN=1;; --with-owner) WITHOWN=1;; --dry-run) DRY=1;;
  --target-host) TH="$2"; shift;; --set) SET="$2"; shift;;
  *) echo "unknown arg $1" >&2; exit 2;; esac; shift; done
# --id 는 원격 명령 문자열에도 실리므로 판 이름 꼴만 받는다(latest | 숫자·영문·.-_)
case "$ID" in ""|*[!A-Za-z0-9._-]*) echo '{"restored":false,"error":"--id must be latest or a bundle id"}'; exit 2;; esac
# 총괄 계약(INTERFACES §2b): --set hq-core|all · --target-host <host>
HQ_CORE="eln-vault,eln-hq-secrets,eln-auth,gh,gcloud,aws,ssh,apple-devid,member-iam-signing,shell-loader,seat-env,npm,docker"
case "$SET" in hq-core) ONLY="$HQ_CORE"; CLASS=cred;; all|"") ;; *) echo '{"restored":false,"error":"--set hq-core|all"}'; exit 2;; esac
if [ -n "$TH" ]; then
  # 살아 있는 원격 HOME: 주인(refresh) 사본은 명시(--with-owner)할 때만 — 기본은 건너뛴다
  [ $WITHOWN = 1 ] || SKIPOWN=1
  # 원격 호스트에서 실행: 도구(비밀 0)만 보내고, 그 호스트의 신원(SA)으로 금고를 읽는다
  t0=$(date +%s); S=$(mktemp -d); mkdir -p "$S/dr/tools"
  cp "$T/cred-restore.sh" "$T/cred-smoke.sh" "$T/cred-enum.py" "$S/dr/tools/"; cp "$SPEC" "$S/dr/cred-spec.tsv"; { grep -v ACCOUNT "$D/cred.env" 2>/dev/null || true; } > "$S/dr/cred.env"
  # 도구 전송이 실패하면 멈춘다 — 원격에 남은 옛 도구로 복원하지 않는다(rm 은 전송과 같은 명령 안 · pipefail)
  if ! COPYFILE_DISABLE=1 tar --no-xattrs -C "$S" -czf - dr | ssh -o BatchMode=yes "$TH" 'rm -rf ~/.dr-cred-tools && mkdir -p ~/.dr-cred-tools && tar -C ~/.dr-cred-tools -xzf - 2>/dev/null && test -x ~/.dr-cred-tools/dr/tools/cred-restore.sh'; then
    rm -rf "$S"; echo "{\"restored\":false,\"target_host\":\"$TH\",\"error\":\"tool transfer failed\",\"sec\":$(( $(date +%s)-t0 ))}"; exit 1
  fi
  rm -rf "$S"
  a=(--home '$HOME' --class "$CLASS" --id "$ID" --identity "$IDN" --source "$SRC"); [ -n "$ONLY" ] && a+=(--only "$ONLY"); [ $SKIPOWN = 1 ] && a+=(--skip-owner); [ $DRY = 1 ] && a+=(--dry-run)
  if [ "$IDN" = local-vault ]; then
    # 이 호스트 금고의 HQ 키를 ssh stdin 으로만 넘긴다(argv·파일 0)
    a=(--home '$HOME' --class "$CLASS" --id "$ID" --identity env --source "$SRC"); [ -n "$ONLY" ] && a+=(--only "$ONLY"); [ $SKIPOWN = 1 ] && a+=(--skip-owner); [ $DRY = 1 ] && a+=(--dry-run)
    rj=$(eln secret env --names HQ_CRED_AGE_IDENTITY 2>/dev/null | sed -E "s/^export [A-Z_]+=//; s/^'//; s/'\$//" | ssh -o BatchMode=yes "$TH" "CRED_AGE_IDENTITY=\$(cat) ~/.dr-cred-tools/dr/tools/cred-restore.sh ${a[*]}" | tail -1)
  else
    rj=$(ssh -o BatchMode=yes "$TH" "~/.dr-cred-tools/dr/tools/cred-restore.sh ${a[*]}" </dev/null | tail -1)
  fi
  sj=$( [ $DRY = 1 ] && echo '{}' || ssh -o BatchMode=yes "$TH" 'command -v eln >/dev/null && ~/.dr-cred-tools/dr/tools/cred-smoke.sh --home $HOME 2>/dev/null | tail -1 || echo "{\"skipped\":\"no eln\"}"' </dev/null)
  python3 - "$rj" "$sj" "$TH" "$SET" "$(( $(date +%s)-t0 ))" "$SPEC" "$ID" <<'PY'
import json,sys
rj,sj,th,st,sec,spec,want=sys.argv[1:]
try: r=json.loads(rj)
except Exception: r={"restored":False,"raw":rj[:200]}
try: s=json.loads(sj)
except Exception: s={"raw":sj[:200]}
placed=sum((c.get("result") or {}).get("placed",0) for c in r.get("classes",[]))
missing=[c.get("class") for c in r.get("classes",[]) if not c.get("ok")] + ([] if r.get("restored") else ["restore:"+str(r.get("error","failed"))])
# 고른 판이 원격에서 실제로 쓰였나(--id latest 가 아니면 모든 class 영수의 id 가 같아야 한다)
if want != "latest": missing += [f"id-mismatch:{c.get('class')}" for c in r.get("classes",[]) if c.get("ok") and c.get("id") != want]
relog=[l.split("\t")[0] for l in open(spec) if l.strip() and not l.startswith("#") and len(l.split("\t"))>3 and l.split("\t")[3] in ("relogin","bundle-owner")]
ok=bool(r.get("restored") is True and not missing)
print(json.dumps({"restored":ok,"placed":placed,"target_host":th,"set":st or "all","id":want,"missing":missing,
  "needs_crown_device_login":relog if st=="hq-core" else [x for x in relog if x in ("codex-seat-team","tailscale")],
  "smoke":s,"receipt":r,"sec":int(sec)},ensure_ascii=False))
sys.exit(0 if ok else 1)
PY
  exit $?
fi
[ -n "$H" ] || { echo '{"restored":false,"error":"--home required"}'; exit 2; }
t0=$(date +%s); mkdir -p "$H"; chmod 700 "$H"
W=$(mktemp -d "${TMPDIR:-/tmp}/credrst.XXXXXX"); chmod 700 "$W"; trap 'rm -rf "$W"' EXIT
g(){ if [ -n "$GACCT" ] && gcloud auth list --format='value(account)' 2>/dev/null | grep -qx "$GACCT"; then gcloud --account "$GACCT" "$@"; else gcloud "$@"; fi; }
OS=$(uname -s)
# 1) 복호 키 → 파일(0600 · 작업 폴더 안 · 끝나면 지움)
case "$IDN" in
  gsm) # 프로젝트 목록을 차례로: 이 호스트 신원이 읽을 수 있는 첫 곳(클라우드 본부 = example-project SA)
    for pb in $SOURCES; do PROJECT="${pb%%=*}"; BUCKET="${pb#*=}"
      g secrets versions access latest --secret HQ_CRED_AGE_IDENTITY --project "$PROJECT" 2>/dev/null | grep '^AGE-SECRET-KEY-' > "$W/id" && break
    done ;;
  vault) eln secret env --names HQ_CRED_AGE_IDENTITY 2>/dev/null | sed -E "s/^export [A-Z_]+=//; s/^'//; s/'\$//" > "$W/id" ;;
  env) printf '%s\n' "${CRED_AGE_IDENTITY:-}" > "$W/id" ;;
  file:*) cp "${IDN#file:}" "$W/id" ;;
esac
chmod 600 "$W/id"; grep -q '^AGE-SECRET-KEY-' "$W/id" || { echo "{\"restored\":false,\"error\":\"identity unavailable via $IDN\"}"; exit 3; }
[ -n "$BUCKET" ] || { pb="${SOURCES%% *}"; PROJECT="${pb%%=*}"; BUCKET="${pb#*=}"; }
RES=(); USED=""
# 주인 사본 = bundle-owner(codex 등) ⊕ keychain(Claude OAuth refresh 단계 파일 · 리눅스에선 .credentials.json 병합)
OWNER_ENTRIES=$(awk -F'\t' '!/^#/ && ($4=="bundle-owner" || $4=="keychain"){print $1}' "$SPEC" 2>/dev/null | tr '\n' ' ')
for cls in cred config; do
  [ "$CLASS" = all ] || [ "$CLASS" = "$cls" ] || continue
  t1=$(date +%s); bid="$ID"
  case "$SRC" in
    gcs)
      # 키를 읽은 버킷 먼저, 그다음 CRED_SOURCES 순서 — 불통·판 없음이면 다음 버킷(같은 받는 쪽 키로 봉인된 사본)
      tried=" "; got=""
      for b in "$BUCKET" $(for pb in $SOURCES; do printf '%s ' "${pb#*=}"; done); do
        [ -n "$b" ] || continue; case "$tried" in *" $b "*) continue;; esac; tried="$tried$b "
        bb="$ID"; [ "$bb" = latest ] && bb=$(g storage cat "$b/$cls/LATEST.json" 2>/dev/null | python3 -c 'import json,sys;print(json.load(sys.stdin)["id"])' 2>/dev/null)
        [ -n "$bb" ] || continue
        rm -f "$W/bundle.tar.zst.age" "$W/MANIFEST.json"
        if g storage cp -q "$b/$cls/$bb/bundle.tar.zst.age" "$b/$cls/$bb/MANIFEST.json" "$W/" >/dev/null 2>&1 && [ -s "$W/bundle.tar.zst.age" ] && [ -s "$W/MANIFEST.json" ]; then got="$b"; bid="$bb"; break; fi
      done
      [ -n "$got" ] && USED="$got" ;;
    mirror:*)
      mh="${SRC#mirror:}"; [ "$bid" = latest ] && bid=$(ssh -o BatchMode=yes "$mh" "cat ~/.elanous-cred-vault/$cls/LATEST" 2>/dev/null)
      ssh -o BatchMode=yes "$mh" "cat ~/.elanous-cred-vault/$cls/$bid/bundle.tar.zst.age" > "$W/bundle.tar.zst.age" 2>/dev/null
      ssh -o BatchMode=yes "$mh" "cat ~/.elanous-cred-vault/$cls/$bid/MANIFEST.json" > "$W/MANIFEST.json" 2>/dev/null ;;
    dir:*)
      p="${SRC#dir:}"; [ "$bid" = latest ] && bid=$(ls -1 "$p/$cls" | grep '^2' | sort | tail -1)
      cp "$p/$cls/$bid/bundle.tar.zst.age" "$p/$cls/$bid/MANIFEST.json" "$W/" 2>/dev/null ;;
  esac
  [ -s "$W/bundle.tar.zst.age" ] || { RES+=("{\"class\":\"$cls\",\"ok\":false,\"error\":\"bundle not found\",\"id\":\"$bid\"}"); continue; }
  mkdir -p "$W/x"; chmod 700 "$W/x"
  if ! age -d -i "$W/id" "$W/bundle.tar.zst.age" | zstd -q -d -c | ( cd "$W/x" && tar -xf - ) 2>/dev/null; then
    RES+=("{\"class\":\"$cls\",\"ok\":false,\"error\":\"decrypt/extract failed\",\"id\":\"$bid\"}"); rm -rf "$W/x" "$W/bundle.tar.zst.age"; continue; fi
  # 2) 고른 항목만 · 주인 사본 건너뛰기
  python3 - "$W/MANIFEST.json" "$W/x" "$H" "$ONLY" "$([ $SKIPOWN = 1 ] && echo "$OWNER_ENTRIES")" "$OS" "$DRY" > "$W/r.json" <<'PY'
import json, os, shutil, sys
man, src, home, only, skip, osn, dry = sys.argv[1:]
m = json.load(open(man)); only = set(filter(None, only.split(','))); skip = set(skip.split())
import time
placed = skipped = missing = backed = 0; per = {}; stamp = os.environ.get("CRED_RESTORE_STAMP") or time.strftime('%Y%m%dT%H%M%S')  # 시험만 고정
def aside(p):  # 옆으로 옮길 이름 — 이미 있으면 -1, -2 … (같은 초 두 번 복원 · 같은 실행의 병합 백업이 앞 백업을 덮지 않게)
    b = f"{p}.pre-dr-restore-{stamp}"; i = 1
    while os.path.lexists(b): b = f"{p}.pre-dr-restore-{stamp}-{i}"; i += 1
    return b
for f in m["files"]:
    e, rel = f["entry"], f["path"]
    if (only and e not in only) or e in skip:
        skipped += 1; continue
    s = os.path.join(src, rel)
    if not os.path.lexists(s):
        missing += 1; per.setdefault(e, {"ok": 0, "missing": 0})["missing"] += 1; continue
    dst_rel = rel
    if osn != "Darwin" and rel.startswith("Library/Application Support/"):
        dst_rel = ".local/share/" + rel[len("Library/Application Support/"):]
    d = os.path.join(home, dst_rel)
    if dry != "1":
        os.makedirs(os.path.dirname(d), mode=0o700, exist_ok=True)
        if os.path.lexists(d):  # 지우지 않는다 — 더 새 토큰일 수 있다(회전 refresh) · 옆으로 옮겨 보존
            os.rename(d, aside(d)); backed += 1
        if os.path.islink(s): os.symlink(os.readlink(s), d)
        else:
            shutil.copy2(s, d); os.chmod(d, os.stat(d).st_mode & 0o700)  # 놓은 파일만 go-rwx(HOME 전체 권한은 건드리지 않음)
    placed += 1; per.setdefault(e, {"ok": 0, "missing": 0})["ok"] += 1
# 키체인 단계 파일 → 리눅스 Claude 자격 파일 병합(macOS 는 단계 파일로 남겨 둔다)
import glob
merged = False
if osn != "Darwin" and dry != "1" and "claude-default" not in skip:
    best = None
    for kf in glob.glob(os.path.join(home, ".dr-keychain", "*.json")):
        try: o = json.load(open(kf)).get("claudeAiOauth") or {}
        except Exception: continue
        if o.get("refreshToken") and (best is None or (o.get("expiresAt") or 0) > best[0]): best = ((o.get("expiresAt") or 0), kf)
    if best:
        cpath = os.path.join(home, ".claude", ".credentials.json")
        cur = json.load(open(cpath)) if os.path.exists(cpath) else {}
        if os.path.exists(cpath): shutil.copy2(cpath, aside(cpath)); backed += 1
        cur["claudeAiOauth"] = json.load(open(best[1]))["claudeAiOauth"]; os.makedirs(os.path.dirname(cpath), exist_ok=True)
        with open(cpath, "w") as fh: json.dump(cur, fh)
        os.chmod(cpath, 0o600); merged = True
print(json.dumps({"placed": placed, "skipped": skipped, "missing": missing, "backed_up": backed, "entries": len(per), "keychain_merged": merged}))
PY
  r=$(cat "$W/r.json"); rm -rf "$W/x" "$W/bundle.tar.zst.age"
  RES+=("{\"class\":\"$cls\",\"ok\":true,\"id\":\"$bid\",\"sec\":$(( $(date +%s)-t1 )),\"result\":$r}")
done
ok=true; for x in "${RES[@]}"; do case "$x" in *'"ok":false'*) ok=false;; esac; done
printf '{"restored":%s,"home":"%s","vault":"'"${USED:-$BUCKET}"'","identity":"%s","source":"%s","skip_owner":%s,"restore_sec":%s,"classes":[%s]}\n' \
  "$ok" "$H" "${IDN%%:*}" "${SRC%%:*}" "$([ $SKIPOWN = 1 ] && echo true || echo false)" "$(( $(date +%s)-t0 ))" "$(IFS=,; echo "${RES[*]}")"
[ "$ok" = true ]
