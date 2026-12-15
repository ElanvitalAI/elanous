#!/usr/bin/env bash
# cred-drill-guest.sh — 빈 클라우드 VM(SA hq-dr-restore) 안에서 금고 복원 ⊕ 스모크. 값 출력 0 · 끝나면 복원본 삭제.
# cell: DR-CREDENTIAL-VAULT · expires: 제품 CLI `eln secret dr drill` 착지 때 은퇴
# 쓰임(호스트에서): gcloud compute ssh <vm> --command 'bash -s' < cred-drill-guest.sh   (/tmp/dr.tgz 에 도구 사본 미리)
set -u
T0=$(date +%s)
sudo DEBIAN_FRONTEND=noninteractive apt-get -qq update >/dev/null 2>&1
sudo DEBIAN_FRONTEND=noninteractive apt-get -qq install -y age zstd curl python3 >/dev/null 2>&1
T1=$(date +%s)
mkdir -p ~/drill && tar -C ~/drill -xzf /tmp/dr.tgz
echo "vm_identity=$(gcloud config get-value account 2>/dev/null | sed 's/@.*/@…/')"
gcloud secrets versions access latest --secret GEMINI_API_KEY --project elanous-ops >/dev/null 2>&1 \
  && echo "least_priv=FAIL(other secret readable)" || echo "least_priv=ok(other secret denied)"
H=$HOME/restored
~/drill/dr/tools/cred-restore.sh --home "$H" --class cred --identity gsm --source gcs | tail -1
T2=$(date +%s)
ok=0; n=0
for ac in $(CLOUDSDK_CONFIG=$H/.config/gcloud gcloud auth list --format='value(account)' 2>/dev/null); do
  n=$((n+1)); CLOUDSDK_CONFIG=$H/.config/gcloud gcloud projects describe elanous-ops --account "$ac" --format='value(projectId)' >/dev/null 2>&1 && ok=$((ok+1))
done; echo "smoke gcloud restored human accounts working=$ok/$n"
vget(){ python3 - "$H/.elanous/secrets.json" "$1" <<'PY'
import json,sys
d=json.load(open(sys.argv[1])).get("secrets",{}); v=d.get(sys.argv[2])
v=v.get("value") if isinstance(v,dict) else v
sys.stdout.write(v or "")
PY
}
t=$(vget TELEGRAM_OP_BOT_TOKEN); printf 'url = "https://api.telegram.org/bot%s/getMe"\n' "$t" | curl -s -m 10 -K - | python3 -c 'import json,sys;print("smoke telegram getMe=", "GREEN" if json.load(sys.stdin).get("ok") else "RED")'; t=""
t=$(vget OPENROUTER_API_KEY); printf 'url = "https://openrouter.ai/api/v1/key"\nheader = "Authorization: Bearer %s"\n' "$t" | curl -s -m 10 -K - -o /dev/null -w 'smoke openrouter /key=%{http_code}\n'; t=""
ssh-keygen -y -f "$H/.ssh/id_ed25519" 2>/dev/null | awk '{print $2}' | cmp -s - <(awk '{print $2}' "$H/.ssh/id_ed25519.pub") && echo "smoke ssh keypair=GREEN" || echo "smoke ssh keypair=RED"
[ -s "$H/.config/gh/hosts.yml" ] && echo "gh hosts.yml=present"
[ -f "$H/.claude/.credentials.json" ] && python3 -c 'import json,sys;d=json.load(open(sys.argv[1]));print("claude creds merged(linux)=", "claudeAiOauth" in d, "mcpOAuth=",len(d.get("mcpOAuth") or {}))' "$H/.claude/.credentials.json"
[ -d "$H/.local/share/com.vercel.cli" ] && echo "vercel mapped to .local/share=yes"
echo "files=$(find "$H" -type f | wc -l) apt_sec=$((T1-T0)) restore_sec=$((T2-T1)) total_sec=$(( $(date +%s)-T0 ))"
rm -rf "$H" ~/drill /tmp/dr.tgz
