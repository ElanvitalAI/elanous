#!/usr/bin/env bash
# cred-watch.sh — 상시 동기 ⊕ 나이 지표 ⊕ 만료 임박 알림(텔레그램 · 조건당 12h 1회). 값 출력 0.
# cell: DR-CREDENTIAL-VAULT (0.4.14 · P0 · GUARDIAN) · expires: 제품 트리거(넥서스 스케줄러 `secret.dr.snapshot`) 착지 때 은퇴
# 스케줄 = 넥서스 트리거 graphs/triggers/cred-vault-sync.yaml(30분 · scope hq · 레시피 cmd:cred-vault-sync) — 손 launchd·cron 아님.
#   cred 묶음 = 바뀌면 즉시(지문 비교) · config 묶음 = 24h 1회.
# 끝 줄 JSON 의 outcome: ok(모든 사본 성공) · fail(cred/config 스냅샷 rc≠0 — 거울 실패 포함 · 종료 코드도 ≠0) · none(건너뜀: paused ·
#   not-configured = 이 호스트에 DR 묶음 설정 없음 · host-changed = 마지막 묶음을 만든 호스트가 아님 → 부분 HOME 이 LATEST 를 덮지 않게).
#   host-changed 를 일부러 넘기려면 cred.env 에 CRED_ALLOW_HOST_CHANGE=1.
# 로컬 매니페스트(cred-state/last-cred.manifest.json)가 없거나 못 읽으면 = 덮어쓰기 거부(POST-LAND-CORE-45959-FU): outcome fail ·
#   status.json refused ⊕ 경보(12h 1회) · 스냅샷 0 → 부분 HOME 으로 기동한 새 HQ 가 기존 LATEST 를 덮지 않는다.
#   이 호스트가 첫 원천이면 사람이 한 번 `cred-watch.sh --bootstrap`(cred 스냅샷 --force) — 성공하면 매니페스트가 생겨 다음부터 스케줄이 돈다.
# 상태 폴더: CRED_STATE_DIR(시험·런북) → 없으면 자리 상태(ELANOUS_SEAT_STATE · 기본 = resource facts)의 OP/dr-1213.
# 지표: cred-state/status.json(트리거 goal) · cred-state/age.tsv (account · 나이 · 상태)
set -uo pipefail
T="$(cd "$(dirname "$0")" && pwd)"
BOOT=0
while [ $# -gt 0 ]; do case "$1" in --bootstrap) BOOT=1;; *) echo "{\"outcome\":\"fail\",\"error\":\"unknown arg $1\"}"; exit 2;; esac; shift; done
if [ -z "${CRED_STATE_DIR:-}" ]; then
  SEAT="${ELANOUS_SEAT_STATE:-$(bun -e "const d=await import('$T/../../src/kit/resource-facts/defaults.ts'); const {join}=await import('node:path'); const {homedir}=await import('node:os'); console.log(join(homedir(), ...d.DEFAULT_SEAT_STATE_SEGMENTS))" 2>/dev/null)}"
  [ -n "$SEAT" ] || { echo '{"outcome":"fail","error":"seat state unresolved"}'; exit 3; }
  CRED_STATE_DIR="$SEAT/OP/dr-1213"
fi
D="$CRED_STATE_DIR"; export CRED_STATE_DIR
ST="$D/cred-state"; mkdir -p "$ST"
skip_run(){ printf '{"ts":%s,"skipped":"%s","alerts":[]}\n' "$(date +%s)" "$1" > "$ST/status.json"; echo "{\"outcome\":\"none\",\"skipped\":\"$1\"}"; exit 0; }
# 경보: status.json 의 alerts 를 조건당 12h 1회 eln notify(값 0)
notify_alerts(){
python3 - "$ST" <<'PY' | while IFS= read -r line; do [ -n "$line" ] && eln notify "🔐 [DR 금고] $line" >/dev/null 2>&1; done
import json, os, sys, time
st = sys.argv[1]; s = json.load(open(f"{st}/status.json")); seen_p = f"{st}/alert-seen.json"
seen = json.load(open(seen_p)) if os.path.exists(seen_p) else {}
now = time.time()
for k, msg in s.get("alerts", []):
    if now - seen.get(k, 0) > 12 * 3600: print(msg); seen[k] = now
json.dump(seen, open(seen_p, "w"))
PY
}
refuse_run(){ # $1 사유 — 덮어쓰기 거부: 스냅샷 0 · 사유 ⊕ 경보 · outcome fail
  python3 -c 'import json,sys,time;r=sys.argv[2];print(json.dumps({"ts":int(time.time()),"refused":r,"alerts":[["refused-"+r,f"로컬 묶음 매니페스트 {r} — 30분 동기가 기존 LATEST 를 덮지 않게 거부했다(스냅샷 0). 이 호스트가 정말 새 원천이면 cred-watch.sh --bootstrap 1회"]]},ensure_ascii=False))' "$ST" "$1" > "$ST/status.json"
  notify_alerts
  echo "{\"outcome\":\"fail\",\"refused\":\"$1\"}"; exit 4
}
[ -f "$D/cred.env" ] || [ -f "$D/cred-spec.tsv" ] || skip_run not-configured
[ -f "$D/cred.env" ] && { set -a; . "$D/cred.env"; set +a; }
[ -f "$ST/pause" ] && skip_run paused
MAN="$ST/last-cred.manifest.json"
# host 는 비어 있지 않은 문자열만 유효 — null · "None" · "" · 공백 · 문자열 아님 = 읽기 실패와 같다(CRED_ALLOW_HOST_CHANGE 로도 못 넘긴다)
last_host=$(python3 -c 'import json,sys;h=json.load(open(sys.argv[1])).get("host");print(h.strip() if isinstance(h,str) and h.strip() not in ("","None","null") else "")' "$MAN" 2>/dev/null || true)
if [ -z "$last_host" ] && [ "$BOOT" = 0 ]; then refuse_run "$([ -e "$MAN" ] && echo local-manifest-unreadable || echo no-local-manifest)"; fi
if [ -n "$last_host" ] && [ "$last_host" != "$(hostname -s)" ] && [ -z "${CRED_ALLOW_HOST_CHANGE:-}" ]; then skip_run host-changed; fi
export CLOUDSDK_CORE_ACCOUNT="${CRED_GCP_ACCOUNT:-}"
[ -n "${CRED_PRE_ENV:-}" ] && [ -r "$CRED_PRE_ENV" ] && . "$CRED_PRE_ENV"  # 운영 자격 훅(예: 자동화 SA env) · 실패하면 아무것도 안 바꿈
now=$(date +%s)
snap=$("$T/cred-snapshot.sh" --class cred $([ "$BOOT" = 1 ] && echo --force) 2>/dev/null); src=$?; snap=$(printf "%s\n" "$snap" | tail -1)
cfg_last=$(cat "$ST/last-config.epoch" 2>/dev/null || echo 0)
crc=0
if [ $(( now - cfg_last )) -gt 86400 ]; then cfg=$("$T/cred-snapshot.sh" --class config 2>/dev/null); crc=$?; cfg=$(printf "%s\n" "$cfg" | tail -1); else cfg='{"skipped":"<24h"}'; fi
SPEC="${CRED_SPEC:-$D/cred-spec.tsv}"; [ -f "$SPEC" ] || SPEC="$T/cred-spec.tsv"
python3 - "$ST" "$now" "$snap" "$src" "$SPEC" "$crc" <<'PY' > "$ST/status.json"
import json, os, sys, time, glob, subprocess
st, now, snap, src, spec, crc = sys.argv[1], int(sys.argv[2]), sys.argv[3], int(sys.argv[4]), sys.argv[5], int(sys.argv[6])
H = os.path.expanduser("~"); rows = []; alerts = []
def age_h(t): return round((now - t) / 3600, 1)
last = int(open(f"{st}/last-cred.epoch").read()) if os.path.exists(f"{st}/last-cred.epoch") else 0
rows.append(("vault-bundle", age_h(last), "ok" if age_h(last) <= 24.5 and src == 0 else "stale"))
if src != 0: alerts.append(("snapshot-fail", f"금고 묶음 동기 실패(cred-snapshot rc={src} · 6=GCS · 8=대기 호스트 거울) — DR 사본이 최신이 아님"))
if crc != 0: alerts.append(("config-snapshot-fail", f"설정 묶음 동기 실패(cred-snapshot --class config rc={crc})"))
if age_h(last) > 24.5: alerts.append(("bundle-stale", f"금고 묶음 {age_h(last)}h 전이 마지막"))
codex_dirs = []
for l in open(spec, encoding="utf-8"):
    f = l.rstrip("\n").split("\t")
    if len(f) > 4 and not l.startswith("#") and f[0].startswith("codex-") and f[3] == "bundle-owner" and "auth.json" in f[4]:
        codex_dirs.append("~/" + f[4].split("|")[0].rsplit("/auth.json", 1)[0])
for d in codex_dirs:
    p = os.path.expanduser(d + "/auth.json")
    try:
        j = json.load(open(p)); lr = j.get("last_refresh") or ""
        t = time.mktime(time.strptime(lr[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone if lr else 0
        a = age_h(t); s = "ok" if a < 24 * 8 else "refresh-old"
        rows.append((f"codex:{os.path.basename(d)}", a, s))
        if s != "ok": alerts.append((f"codex-{d}", f"codex {d} 마지막 갱신 {a}h 전(8일 넘음) — 재로그인 대비"))
    except Exception: rows.append((f"codex:{os.path.basename(d)}", -1, "unreadable"))
for name, p in [("claude-third", "~/.claude-third/.credentials.json")]:
    try:
        o = json.load(open(os.path.expanduser(p))).get("claudeAiOauth") or {}
        rows.append((name, round(((o.get("expiresAt") or 0) / 1000 - now) / 3600, 1), "ok" if o.get("refreshToken") else "no-refresh"))
    except Exception: rows.append((name, -1, "unreadable"))
for name, p in [("grok", "~/.grok/auth.json"), ("agy", "~/.gemini/antigravity-cli/antigravity-oauth-token"), ("gh", "~/.config/gh/hosts.yml"), ("eln-vault", "~/.elanous/secrets.json")]:
    q = os.path.expanduser(p); rows.append((name, age_h(os.path.getmtime(q)) if os.path.exists(q) else -1, "ok" if os.path.exists(q) else "missing"))
# GSM 회전 주기(라벨 rotated_at · 90일)
try:
    out = subprocess.run(["gcloud", "secrets", "list", "--project", os.environ.get("CRED_PROJECT", "elanous-ops"), "--format=value(name,labels.rotated_at)"], capture_output=True, text=True, timeout=60).stdout
    due = [l.split("\t")[0] for l in out.splitlines() if "\t" in l and l.split("\t")[1] and (now - time.mktime(time.strptime(l.split("\t")[1], "%Y%m%d"))) > 90 * 86400]
    rows.append(("gsm-rotation-due", len(due), "ok" if not due else "due"))
    if due: alerts.append(("rotation-due", f"GSM 회전 주기(90일) 지난 키 {len(due)}개: " + ",".join(due[:6])))
except Exception: rows.append(("gsm-rotation-due", -1, "unknown"))
# gcloud 사람 계정 재인증 필요 여부(토큰 조회만)
r = subprocess.run(["gcloud", "auth", "list", "--format=value(account)"], capture_output=True, text=True, timeout=30).stdout.split()
bad = 0
for a in r:
    if "gserviceaccount" in a: continue
    if subprocess.run(["gcloud", "auth", "print-access-token", "--account", a], capture_output=True, timeout=30).returncode != 0: bad += 1
rows.append(("gcloud-reauth-needed", bad, "ok" if bad == 0 else "reauth"))
# 만료일을 모르는 자격의 점검일(운영 설정 · 예: CRED_TS_AUTHKEY_CHECK_AT)
chk = os.environ.get("CRED_TS_AUTHKEY_CHECK_AT", "")
if chk:
    due = now >= time.mktime(time.strptime(chk, "%Y-%m-%d"))
    rows.append(("tailscale-authkey-check", chk, "due" if due else "ok"))
    if due: alerts.append(("ts-authkey-check", f"Tailscale reusable auth key review is due ({chk}). Check its expiry in the admin console. If you rotate it, update the vault with eln secret set TAILSCALE_AUTHKEY --stdin."))
with open(f"{st}/age.tsv", "w") as fh:
    fh.write("account\tage_h_or_left_h\tstate\n"); [fh.write(f"{a}\t{b}\t{c}\n") for a, b, c in rows]
print(json.dumps({"ts": now, "snapshot": json.loads(snap) if snap.startswith("{") else snap, "snapshot_rc": src, "config_rc": crc, "rows": len(rows), "alerts": alerts}, ensure_ascii=False))
PY
# 알림: 조건당 12h 1회 · 값 0
notify_alerts
# 트리거 판정: 스냅샷(cred·config) 하나라도 rc≠0 이면 outcome fail ⊕ 종료 코드 ≠0 — 거울·업로드 실패가 «성공 런» 으로 남지 않는다.
oc=ok; [ "$src" = 0 ] && [ "$crc" = 0 ] || oc=fail
case "$snap" in \{*) ;; *) snap=null;; esac; case "$cfg" in \{*) ;; *) cfg=null;; esac
echo "{\"outcome\":\"$oc\",\"cred_rc\":$src,\"config_rc\":$crc,\"cred\":$snap,\"config\":$cfg}"
[ "$oc" = ok ]
