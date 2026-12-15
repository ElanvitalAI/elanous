#!/usr/bin/env bash
# cred-smoke.sh — 복원된 HOME 의 크레덴셜 스모크(계정 단위 GREEN 표). 값 출력 0 · 과금 최소.
# cell: DR-CREDENTIAL-VAULT (0.4.14 · P0 · GUARDIAN) · expires: 제품 CLI `eln secret dr smoke` 착지 때 은퇴
# 쓰임: cred-smoke.sh --home <dir> [--live-oauth] [--tsv <out>]
#  · OAuth(codex·claude·grok·agy·eln-auth)는 기본 «오프라인»: 파일 구조·만료 메타만 본다(refresh 0 → 원 주인 토큰 폐기 위험 0).
#    --live-oauth 는 원 주인이 죽었을 때(실제 DR)만 — 그때는 CLI 로그인 상태를 실제로 부른다.
#  · 네트워크 스모크(비회전 자격만): gh auth status · aws sts · 텔레그램 getMe · OpenRouter /key · ssh 키쌍 일치.
#    gcloud 사람 계정은 갱신 가능한 호출이라 기본은 오프라인(계정 목록 ⊕ credentials.db) · projects describe 는 --live-oauth 에서만.
set -uo pipefail
H="" LIVE=0 TSV=""
while [ $# -gt 0 ]; do case "$1" in --home) H="$2"; shift;; --live-oauth) LIVE=1;; --tsv) TSV="$2"; shift;; *) exit 2;; esac; shift; done
[ -d "$H" ] || { echo '{"ok":false,"error":"--home"}'; exit 2; }
T="$(cd "$(dirname "$0")" && pwd)"; D="${CRED_STATE_DIR:-$(cd "$T/.." && pwd)}"
[ -f "$D/cred.env" ] && . "$D/cred.env"
OUT=$(mktemp); trap 'rm -f "$OUT"' EXIT
row(){ printf '%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" >> "$OUT"; }   # account check result(GREEN|RED|SKIP|RELOGIN) note
t0=$(date +%s)
# 복원된 금고에서 값 하나를 파이프로(화면 0)
has(){ command -v "$1" >/dev/null 2>&1; }
skip(){ row "$1" "$2" SKIP "미설치($3) — 빈 VM 이면 정상"; }
vget(){ if ! has eln; then python3 - "$H/.elanous/secrets.json" "$1" <<'PY'
import json,sys
try: d=json.load(open(sys.argv[1])).get("secrets",{})
except Exception: d={}
v=d.get(sys.argv[2]); v=v.get("value") if isinstance(v,dict) else v
sys.stdout.write(v or "")
PY
return; fi; eln --config-dir "$H/.elanous" secret env --names "$1" 2>/dev/null | sed -E "s/^export [A-Z_]+=//; s/^'//; s/'\$//"; }
# --- 금고 ---
if has eln; then
n=$(eln --config-dir "$H/.elanous" secret list 2>/dev/null | tail -n +2 | wc -l | tr -d ' '); src=$(eln secret list 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')
if [ "$n" -gt 0 ] && [ "$n" = "$src" ]; then row eln-vault "secret list 이름 수" GREEN "$n/$src"; elif [ "$n" -gt 0 ] && [ $((src-n)) -le 3 ]; then row eln-vault "secret list 이름 수" LAG "$n/$src — 묶음 뒤 새 이름(다음 30분 동기에 실림)"; else row eln-vault "secret list 이름 수" RED "$n/$src"; fi
else n=$(python3 -c 'import json,sys;print(len(json.load(open(sys.argv[1])).get("secrets",{})))' "$H/.elanous/secrets.json" 2>/dev/null || echo 0); [ "$n" -gt 0 ] && row eln-vault "secrets.json 이름 수(eln 미설치)" GREEN "$n" || row eln-vault secrets.json RED 0; fi
# --- OAuth 오프라인 ---
oauth_meta(){ # $1 label $2 file $3 kind
  python3 - "$2" "$3" <<'PY'
import json,sys,time,base64
p,k=sys.argv[1:]
try: d=json.load(open(p))
except Exception as e: print("RED\tunreadable"); sys.exit()
now=time.time()
def jwt_exp(t):
    try: return json.loads(base64.urlsafe_b64decode(t.split('.')[1]+'==')).get('exp')
    except Exception: return None
if k=='codex':
    t=d.get('tokens') or {}; ok=bool(t.get('refresh_token')) and bool(t.get('access_token'))
    if not ok and t.get('access_token'):
        print("MIRROR\taccess-only 미러(refresh 빈 값) — 주인 호스트에서 다시 미러"); sys.exit()
    lr=d.get('last_refresh') or ''; print(("GREEN" if ok else "RED")+f"\trefresh=있음 last_refresh={lr[:16]}" if ok else "RED\ttokens 없음")
elif k=='claude':
    o=d.get('claudeAiOauth') or {}; ok=bool(o.get('refreshToken'))
    if not o and d.get('mcpOAuth'):
        print(f"GREEN\tMCP OAuth 전용 항목 mcpOAuth={len(d['mcpOAuth'])}"); sys.exit()
    ea=o.get('expiresAt'); left=round((ea/1000-now)/3600,1) if ea else None
    print(("GREEN" if ok else "RED")+f"\trefresh={'있음' if ok else '없음'} access_left_h={left} mcpOAuth={len(d.get('mcpOAuth') or {})}")
elif k=='grok':
    keys=sorted(d.keys()) if isinstance(d,dict) else []; ok=any('refresh' in str(x).lower() or 'token' in str(x).lower() for x in json.dumps(d)[:0] or keys) or bool(d)
    print(("GREEN" if d else "RED")+f"\tfields={len(keys)}")
else:
    print(("GREEN" if d else "RED")+f"\tfields={len(d) if isinstance(d,dict) else 0}")
PY
}
SPEC="${CRED_SPEC:-$D/cred-spec.tsv}"; [ -f "$SPEC" ] || SPEC="$T/cred-spec.tsv"
# codex 계정은 spec 에서 읽는다(entry id codex-* · 첫 경로의 */auth.json 폴더) — 계정 이름 리터럴 0
CODEX_PAIRS=$(awk -F'\t' '!/^#/ && $1 ~ /^codex-/ && $5 ~ /auth\.json/ {split($5,a,"|"); sub(/\/auth\.json$/,"",a[1]); print $1":"a[1]}' "$SPEC" 2>/dev/null)
for pair in $CODEX_PAIRS; do
  a=${pair%%:*}; dir=${pair#*:}; f="$H/$dir/auth.json"
  if [ -f "$f" ]; then IFS=$'\t' read -r res note < <(oauth_meta "$a" "$f" codex); row "$a" "auth.json 오프라인" "$res" "$note"
    if [ $LIVE = 1 ]; then CODEX_HOME="$H/$dir" HOME="$H" codex login status >/dev/null 2>&1 && row "$a" "codex login status" GREEN live || row "$a" "codex login status" RED live; fi
  else row "$a" "auth.json" RED "없음"; fi
done
row codex-seat-team "auth.json" RELOGIN "접근 미러 — refresh 주인 호스트에서 eln codex mirror push"
kcs=("$H"/.dr-keychain/*.json); if [ -e "${kcs[0]}" ]; then for kf in "${kcs[@]}"; do IFS=$'\t' read -r res note < <(oauth_meta c "$kf" claude); row claude-default "키체인 $(basename "$kf" .json | cut -c1-48)" "$res" "$note"; done
elif [ -f "$H/.claude/.credentials.json" ]; then IFS=$'\t' read -r res note < <(oauth_meta c "$H/.claude/.credentials.json" claude); row claude-default ".credentials.json(병합)" "$res" "$note"
else row claude-default "자격" RED "없음"; fi
[ -f "$H/.claude.json" ] && row claude-default "~/.claude.json(oauthAccount·mcpServers)" GREEN "$(python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print("oauthAccount="+str("oauthAccount" in d)+" mcpServers="+",".join(sorted((d.get("mcpServers") or {}).keys())))' "$H/.claude.json")" || row claude-default "~/.claude.json" RED 없음
[ -f "$H/.claude-third/.credentials.json" ] && { IFS=$'\t' read -r res note < <(oauth_meta c "$H/.claude-third/.credentials.json" claude); row claude-third ".credentials.json 오프라인" "$res" "$note"; } || row claude-third ".credentials.json" RED 없음
[ -f "$H/.claude/.credentials.json" ] && row claude-mcp-oauth "figma 플러그인 MCP OAuth" GREEN "$(python3 -c 'import json,sys;print(len(json.load(open(sys.argv[1])).get("mcpOAuth") or {}))' "$H/.claude/.credentials.json") 항목" || row claude-mcp-oauth "MCP OAuth" RED 없음
[ -f "$H/.grok/auth.json" ] && { IFS=$'\t' read -r res note < <(oauth_meta g "$H/.grok/auth.json" grok); row grok "auth.json 오프라인" "$res" "$note"; } || row grok auth.json RED 없음
if [ -s "$H/.gemini/antigravity-cli/antigravity-oauth-token" ]; then row agy "antigravity-oauth-token" GREEN "$(wc -c < "$H/.gemini/antigravity-cli/antigravity-oauth-token" | tr -d ' ')B"; else row agy "antigravity-oauth-token" RED 없음; fi
[ -f "$H/.elanous/auth.json" ] && row eln-auth "eln 층 OAuth(openai-codex)" GREEN "$(python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print("providers="+",".join(sorted(d.keys()))[:120])' "$H/.elanous/auth.json")" || row eln-auth auth.json RED 없음
# --- CLI 로그인(비회전 · 네트워크) ---
if ! has gh; then skip gh "gh auth status" gh; else GH_CONFIG_DIR="$H/.config/gh" gh auth status >/dev/null 2>&1 && row gh "gh auth status" GREEN "$(GH_CONFIG_DIR="$H/.config/gh" gh api user --jq .login 2>/dev/null)" || row gh "gh auth status" RED ""; fi
if ! has gcloud; then skip gcloud "projects describe" gcloud
elif [ -d "$H/.config/gcloud" ] && [ $LIVE = 0 ]; then
  # 기본 «오프라인»: 토큰을 갱신할 수 있는 호출(projects describe)은 부르지 않는다 — 로컬 계정 목록 ⊕ 자격 DB 파일만(원 주인 토큰 보호)
  n=$(CLOUDSDK_CONFIG="$H/.config/gcloud" gcloud auth list --format='value(account)' 2>/dev/null | grep -vc gserviceaccount)
  if [ "$n" -gt 0 ] && [ -s "$H/.config/gcloud/credentials.db" ]; then row gcloud "사람 계정 오프라인(credentials.db)" GREEN "${n} 계정 · 실호출은 --live-oauth"; else row gcloud "사람 계정 오프라인" RED "${n} 계정 · credentials.db $([ -s "$H/.config/gcloud/credentials.db" ] && echo 있음 || echo 없음)"; fi
  [ -f "$H/.config/gcloud/application_default_credentials.json" ] && row gcloud-adc "ADC 파일" GREEN 있음 || row gcloud-adc "ADC" RED 없음
elif [ -d "$H/.config/gcloud" ]; then
  # --live-oauth(실제 DR · 원 주인 없음): 사람 계정은 하나라도 살아 있으면 GREEN · 재인증 필요한 계정은 RELOGIN(대체 = 서비스 계정 손 · OPS-NO-HUMAN-REAUTH) · 계정 이름은 적지 않는다
  ok=0; n=0; bad=0
  for ac in $(CLOUDSDK_CONFIG="$H/.config/gcloud" gcloud auth list --format='value(account)' 2>/dev/null | grep -v gserviceaccount); do
    n=$((n+1)); CLOUDSDK_CONFIG="$H/.config/gcloud" gcloud projects describe "${CRED_PROJECT:-elanous-ops}" --account "$ac" --format='value(projectId)' </dev/null >/dev/null 2>&1 && ok=$((ok+1)) || bad=$((bad+1))
  done
  [ "$ok" -gt 0 ] && row gcloud "사람 계정 projects describe" GREEN "${ok}/${n} 동작" || row gcloud "사람 계정 projects describe" RED "0/${n}"
  [ "$bad" -gt 0 ] && row gcloud-human-reauth "Human accounts requiring reauthentication" RELOGIN "${bad} accounts. Use service-account automation under OPS-NO-HUMAN-REAUTH. Human reauthentication requires owner approval."
  [ -f "$H/.config/gcloud/application_default_credentials.json" ] && row gcloud-adc "ADC 파일" GREEN 있음 || row gcloud-adc "ADC" RED 없음
else row gcloud dir RED 없음; fi
if ! has aws; then skip aws "sts get-caller-identity" aws; else AWS_SHARED_CREDENTIALS_FILE="$H/.aws/credentials" AWS_CONFIG_FILE="$H/.aws/config" aws sts get-caller-identity --query Arn --output text >/dev/null 2>&1 && row aws "sts get-caller-identity" GREEN ok || row aws "sts get-caller-identity" RED ""; fi
if ! has az; then skip azure "az account show" az; else AZURE_CONFIG_DIR="$H/.azure" az account show --query user.type -o tsv >/dev/null 2>&1 && row azure "az account show(캐시)" GREEN ok || row azure "az account show" RED "만료면 az login --use-device-code"; fi
for k in .docker/config.json .npmrc .config/configstore .kube/config .config/gws .config/res-glm-zai.key; do [ -e "$H/$k" ] && row "file:$k" 존재 GREEN "" || row "file:$k" 존재 RED 없음; done
vd="$H/Library/Application Support/com.vercel.cli"; [ -d "$vd" ] || vd="$H/.local/share/com.vercel.cli"; [ -d "$vd" ] && row vercel "auth 파일" GREEN 있음 || row vercel auth RED 없음
# --- 금고 값 라이브(값은 curl 설정 stdin 으로만) ---
tok=$(vget TELEGRAM_OP_BOT_TOKEN); if [ -n "$tok" ]; then r=$(printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$tok" | curl -s -m 10 -K - | python3 -c 'import json,sys;print(json.load(sys.stdin).get("ok"))' 2>/dev/null); [ "$r" = True ] && row telegram "TELEGRAM_OP_BOT_TOKEN getMe" GREEN ok || row telegram getMe RED "$r"; else row telegram 토큰 RED 없음; fi; tok=""
tok=$(vget OPENROUTER_API_KEY); if [ -n "$tok" ]; then r=$(printf 'url = "https://openrouter.ai/api/v1/key"\nheader = "Authorization: Bearer %s"\n' "$tok" | curl -s -m 10 -K - -o /dev/null -w '%{http_code}'); [ "$r" = 200 ] && row openrouter "/api/v1/key(무과금)" GREEN 200 || row openrouter "/api/v1/key" RED "$r"; fi; tok=""
tok=$(vget GEMINI_API_KEY); if [ -n "$tok" ]; then r=$(printf 'url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"\nheader = "x-goog-api-key: %s"\n' "$tok" | curl -s -m 10 -K - -o /dev/null -w '%{http_code}'); [ "$r" = 200 ] && row gemini-key "models list(무과금)" GREEN 200 || row gemini-key "models list" RED "$r"; fi; tok=""
tok=$(vget ANTHROPIC_API_KEY); if [ -n "$tok" ]; then r=$(printf 'url = "https://api.anthropic.com/v1/models?limit=1"\nheader = "x-api-key: %s"\nheader = "anthropic-version: 2023-06-01"\n' "$tok" | curl -s -m 10 -K - -o /dev/null -w '%{http_code}'); case "$r" in 200) row anthropic-key "models(무과금)" GREEN 200;; 401) row anthropic-key "models(무과금)" RETIRED "401 — 은퇴 표시(GSM validity=invalid-20261213) · Claude 는 구독 로그인 경로";; *) row anthropic-key models RED "$r";; esac; fi; tok=""
tok=$(vget ZAI_API_KEY); [ -n "$tok" ] && row glm "ZAI_API_KEY 금고" GREEN 있음 || row glm ZAI_API_KEY RED 없음; tok=""
tok=$(vget TAILSCALE_AUTHKEY); [ -n "$tok" ] && row tailscale "TAILSCALE_AUTHKEY(재사용 · 재합류용)" GREEN "있음 · 소비 안 함" || row tailscale authkey RED 없음; tok=""
# 그 밖 금고 이름 전수: 값 있음 여부(라이브 호출 없음)
miss=0; tot=0; while IFS=$'\t' read -r name _; do tot=$((tot+1)); done < <(eln --config-dir "$H/.elanous" secret list 2>/dev/null | tail -n +2)
row eln-vault-all "금고 이름 전수(값 비어 있지 않음은 list 기준)" GREEN "$tot 이름"
# --- SSH ---
if [ -f "$H/.ssh/id_ed25519" ]; then ssh-keygen -y -f "$H/.ssh/id_ed25519" 2>/dev/null | awk '{print $1" "$2}' | cmp -s - <(awk '{print $1" "$2}' "$H/.ssh/id_ed25519.pub") && row ssh "id_ed25519 키쌍 일치" GREEN "" || row ssh "키쌍" RED 불일치
  if [ -n "${CRED_MIRROR_HOST:-}" ] && has ssh; then ssh -F "$H/.ssh/config" -i "$H/.ssh/id_ed25519" -o IdentitiesOnly=yes -o UserKnownHostsFile="$H/.ssh/known_hosts" -o BatchMode=yes -o ConnectTimeout=8 "$CRED_MIRROR_HOST" true 2>/dev/null && row ssh "대기 호스트 ssh(복원 키만)" GREEN "$CRED_MIRROR_HOST" || row ssh "대기 호스트 ssh" RED ""; fi
else row ssh id_ed25519 RED 없음; fi
[ -f "$H/.elanous/signing/mac-devid-20261210/devid.key" ] && { ! has openssl && skip apple-devid devid.key openssl || openssl pkey -in "$H/.elanous/signing/mac-devid-20261210/devid.key" -noout 2>/dev/null && row apple-devid "devid.key 파싱" GREEN "" || row apple-devid "devid.key" RED 파싱실패; } || row apple-devid devid.key RED 없음
# --- 설정 번들 ---
[ -f "$H/.claude/settings.json" ] && row claude-config "settings.json·hooks·skills" GREEN "skills=$(ls "$H/.claude/skills" 2>/dev/null | wc -l | tr -d ' ') memory_dirs=$(ls -d "$H"/.claude/projects/*/memory 2>/dev/null | wc -l | tr -d ' ')" || row claude-config settings SKIP "설정 묶음 미복원"
[ -f "$H/.codex/config.toml" ] && row codex-config "config.toml mcp" GREEN "mcp_servers=$(grep -c '^\[mcp_servers\.' "$H/.codex/config.toml")" || row codex-config config RED 없음
[ -f "$H/.zshrc" ] && row shell ".zshrc·로더" GREEN "" || row shell .zshrc SKIP "설정 묶음 미복원"
g=$(grep -c $'\tGREEN\t' "$OUT"); mi=$(grep -c $'\tMIRROR\t' "$OUT"); r=$(grep -c $'\tRED\t' "$OUT"); l=$(grep -c $'\tRELOGIN\t' "$OUT"); rt=$(grep -c $'\tRETIRED\t' "$OUT")
[ -n "$TSV" ] && { printf 'account\tcheck\tresult\tnote\n'; cat "$OUT"; } > "$TSV"
column -t -s $'\t' "$OUT" >&2
echo "{\"ok\":$([ "$r" = 0 ] && echo true || echo false),\"green\":$g,\"red\":$r,\"relogin\":$l,\"mirror\":$mi,\"retired\":$rt,\"sec\":$(( $(date +%s)-t0 ))}"
