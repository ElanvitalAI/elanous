#!/bin/bash
# 로컬 플릿 노드 셋업 — 원격 맥 한 대를 «Pod 풀 ⊕ 시험 샤딩» 노드로 (MANUAL-local-fleet-node-setup).
#   bash scripts/fleet/node-setup.sh <호스트> [--check|--light-worker|--inspection-window active|inactive]
#   <호스트>  ssh 로 닿는 이름(예: msb1 · minih) — 이 맥에서 `ssh -o BatchMode=yes <호스트> true` 가 돼야 한다.
#   --check  영구 설정을 바꾸지 않고 상태만 본다(단계마다 ✓ · ✗ · → 할 일). DNS 점검용 Pod 는 잠깐 만들었다 지운다.
#   원격 `uname -s` = Linux(WSL Ubuntu 등)면 brew·OrbStack·Chrome·~/.zshenv 대신 리눅스 갈래(scripts/fleet/node-setup-linux.sh)를 탄다.
# ⭐ 단계마다 «이미 돼 있으면 건너뛴다» — 몇 번 돌려도 같은 결과(재현 가능한 셋업).
# ⛔ 원격의 다른 컨테이너·앱은 건드리지 않는다. 이 맥의 ~/.kube/config 는 바꾸기 전에 백업한다.
set -u
HOST="${1:?usage: node-setup.sh <host> [--check|--inspection-window]}"; CHECK=0; [ "${2:-}" = "--check" ] && CHECK=1
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
K3S_IMAGE="${ELANOUS_FLEET_K3S_IMAGE:-rancher/k3s:v1.36.4-k3s1}"   # 풀의 모든 노드가 «같은 판» — 판이 갈리면 같은 Job 이 노드마다 다르게 돈다
API_PORT="${ELANOUS_FLEET_API_PORT:-6550}"
CLUSTER=elanous-pool; CTX="pool-$HOST"
BUN_VER="$(bun --version 2>/dev/null)"                              # 이 맥과 같은 bun
unset HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy
R() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" "export PATH=\$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:\$HOME/.orbstack/bin:\$PATH HOMEBREW_NO_AUTO_UPDATE=1; unset HTTPS_PROXY https_proxy HTTP_PROXY http_proxy ALL_PROXY all_proxy; $1"; }
LOCK_TIMEOUT="${FLEET_INSPECTION_LOCK_TIMEOUT_SECONDS:-300}"
LOCK_RETRY="${FLEET_INSPECTION_LOCK_RETRY_SECONDS:-2}"
if ! [[ "$LOCK_TIMEOUT" =~ ^[1-9][0-9]*$ ]] || ! [[ "$LOCK_RETRY" =~ ^[0-9]+([.][0-9]+)?$ ]]; then
  echo "invalid inspection-window lock timeout or retry interval" >&2
  exit 2
fi
LOCK_COMMAND="set -eu; mkdir -p \"\$HOME/.elanous\" || { echo 'inspection window lock parent creation failed: ~/.elanous' >&2; exit 1; }; lock=\"\$HOME/.elanous/inspection-window.lock\"; started=\$(date +%s) || { echo 'inspection window lock clock read failed' >&2; exit 1; }; while ! mkdir \"\$lock\" 2>/dev/null; do now=\$(date +%s) || { echo 'inspection window lock clock read failed' >&2; exit 1; }; elapsed=\$((now - started)); if [ \"\$elapsed\" -ge $LOCK_TIMEOUT ]; then echo 'inspection window lock acquisition timed out' >&2; exit 1; fi; sleep $LOCK_RETRY; done; if ! printf '%s\\n' '$HOST' > \"\$lock/owner\"; then if rm -f \"\$lock/owner\" && rmdir \"\$lock\"; then trap - EXIT; echo 'inspection window lock owner write failed' >&2; else echo 'inspection window lock owner write failed; cleanup failed' >&2; fi; exit 1; fi; trap 'rm -f \"\$lock/owner\"; rmdir \"\$lock\"' EXIT"
if [ "${2:-}" = --inspection-window ]; then
  WINDOW_STATE="${3:-}"
  case "$WINDOW_STATE" in
    active|inactive) ;;
    *) echo "✗ inspection-window state must be active or inactive" >&2; exit 2 ;;
  esac
  R "$LOCK_COMMAND; tmp=\"\$HOME/.elanous/inspection-window.tmp.\$\$\"; printf '%s\\n' '$WINDOW_STATE' > \"\$tmp\"; mv \"\$tmp\" \"\$HOME/.elanous/inspection-window\"; echo 'inspection window state updated: $WINDOW_STATE'"
  exit $?
fi
if [ "${2:-}" = --light-worker ]; then
  WORKER_COMMAND="${ELANOUS_FLEET_LIGHT_WORKER_COMMAND:-scripts/fleet/run-light-worker.sh}"
  if [ -z "$WORKER_COMMAND" ] || [[ "$WORKER_COMMAND" = /* ]] || [[ "$WORKER_COMMAND" = *[!a-zA-Z0-9_./-]* ]]; then
    echo "✗ invalid light-worker command" >&2
    exit 2
  fi
  if [ "$WORKER_COMMAND" != scripts/fleet/run-light-worker.sh ]; then
    echo "✗ light-worker command must use the installed fleet entrypoint" >&2
    exit 2
  fi
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" "export PATH=\\$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:\\$HOME/.orbstack/bin:\\$PATH; mkdir -p ~/.elanous && cat > ~/.elanous/run-light-worker.sh && chmod 700 ~/.elanous/run-light-worker.sh" < "$ROOT/scripts/fleet/run-light-worker.sh" || { echo "✗ light-worker entrypoint installation failed" >&2; exit 1; }
  R "$LOCK_COMMAND; state=\$(cat \"\$HOME/.elanous/inspection-window\") || { echo 'inspection-window status unavailable; light-worker blocked' >&2; exit 1; }; case \"\$state\" in active) echo 'inspection window active; light-worker skipped'; exit 0 ;; inactive) \"\$HOME/.elanous/run-light-worker.sh\" ;; *) echo 'invalid inspection-window status; light-worker blocked' >&2; exit 1 ;; esac"
  exit $?
fi
ok() { printf '  ✓ %s\n' "$1"; }; bad() { printf '  ✗ %s\n' "$1"; FAIL=1; }; todo() { printf '  → %s\n' "$1"; TODO=$((TODO+1)); }
FAIL=0; TODO=0
echo "▶ 노드 $HOST$([ $CHECK = 1 ] && echo ' (점검만)')"

# 1. ssh
R true >/dev/null 2>&1 && ok "ssh" || { bad "ssh 불통 — 이 맥에서 ssh 키·Tailscale 확인"; exit 1; }
# 1b. 원격 OS — Linux(WSL Ubuntu 등)면 리눅스 갈래(scripts/fleet/node-setup-linux.sh · apt·docker-ce·k3d install.sh). 맥은 아래 종전 단계 그대로.
NODE_OS="$(R 'uname -s' 2>/dev/null)"
if [ "$NODE_OS" = Linux ]; then . "$ROOT/scripts/fleet/node-setup-linux.sh"; linux_base; else
# 1c. 전용 서버 macOS 전원·재시작 기본값 — 이 스크립트는 gate·Pod 플릿 호스트 전용이다.
#     --check 는 조회만 한다. sudo -n 이 안 되면 이 단계만 건너뛰고 경고하며, 나머지 셋업은 계속한다.
POWER_POLICY="$ROOT/graphs/policies/fleet-machine-profiles.yaml"
# The hosts mapping uses one plain host/profile pair per line.
LAPTOP_PROFILE="$(awk -v host="$HOST" '
  /^hosts:$/ { in_hosts = 1; next }
  /^[^[:space:]#]/ { in_hosts = 0 }
  in_hosts && $1 == host ":" { print $2; exit }
' "$POWER_POLICY")" || {
  bad "Could not read the macOS machine power policy"
  exit 1
}
LAPTOP_PMSET=""
if [ -n "$LAPTOP_PROFILE" ]; then
  LAPTOP_PMSET="$(bun -e '
    const [policy, profile] = Bun.argv.slice(1);
    const { profiles } = Bun.YAML.parse(await Bun.file(policy).text());
    if (!Object.hasOwn(profiles, profile)) throw new Error("unknown fleet machine power profile");
    const settings = profiles[profile].pmset;
    const pairs = Object.entries(settings);
    if (!Object.hasOwn(settings, "disablesleep") ||
        !pairs.every(([key, value]) => /^[a-z]+$/.test(key) && Number.isSafeInteger(value) && value >= 0)) {
      throw new Error("invalid fleet machine power profile");
    }
    console.log(settings.disablesleep, ...pairs.flat());
  ' "$POWER_POLICY" "$LAPTOP_PROFILE")" || {
    bad "Could not read the macOS machine power profile"
    exit 1
  }
fi
if [ -n "$LAPTOP_PMSET" ]; then
  LAPTOP_LABEL="macOS always-on laptop"
  SLEEP_DISABLED_EXPECTED="${LAPTOP_PMSET%% *}"
  LAPTOP_POWER_OK=1
  if [ $CHECK = 1 ]; then
    if POWER_REPORT="$(R 'pmset -g batt' 2>/dev/null)"; then
      POWER_SOURCE="$(sed -n '1s/[[:space:]]*$//p' <<< "$POWER_REPORT")"
    else
      POWER_SOURCE=""
    fi
    case "$POWER_SOURCE" in
      "Now drawing from 'AC Power'") ;;
      "Now drawing from 'Battery Power'")
        printf '  ⚠ Connect AC power for %s\n' "$LAPTOP_LABEL" >&2
        todo "Connect AC power"
        LAPTOP_POWER_OK=0 ;;
      *)
        printf '  ⚠ Could not determine power source for %s\n' "$LAPTOP_LABEL" >&2
        todo "Verify the power source"
        LAPTOP_POWER_OK=0 ;;
    esac
  fi
  if ! R 'sudo -n true' >/dev/null 2>&1; then
    printf '  ⚠ %s skipped because sudo -n is unavailable\n' "$LAPTOP_LABEL" >&2
    todo "$LAPTOP_LABEL requires sudo"
  elif [ $CHECK = 1 ]; then
    SLEEP_DISABLED="$(R 'sudo -n pmset -g' 2>/dev/null | awk '$1 == "SleepDisabled" { print $2; exit }')"
    if [ "$SLEEP_DISABLED" != "$SLEEP_DISABLED_EXPECTED" ]; then
      todo "$LAPTOP_LABEL requires SleepDisabled=$SLEEP_DISABLED_EXPECTED (found ${SLEEP_DISABLED:-unavailable})"
      LAPTOP_POWER_OK=0
    fi
    if [ "$(R 'sudo -n defaults read /Library/Preferences/com.apple.SoftwareUpdate AutomaticInstallMacOSUpdates' 2>/dev/null)" != 0 ] ||
       [ "$(R 'sudo -n defaults read /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload' 2>/dev/null)" != 0 ]; then
      todo "$LAPTOP_LABEL requires software update defaults"
      LAPTOP_POWER_OK=0
    fi
    [ "$LAPTOP_POWER_OK" = 0 ] || ok "$LAPTOP_LABEL"
  elif R "sudo -n pmset -a ${LAPTOP_PMSET#* } && sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticInstallMacOSUpdates -bool false && sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload -bool false"; then
    ok "Applied $LAPTOP_LABEL settings"
  else
    bad "Could not apply $LAPTOP_LABEL settings"
  fi
elif [ $CHECK = 1 ]; then
  if R 'sudo -n true' >/dev/null 2>&1; then
    POWER_SETTINGS="$(R 'sudo -n pmset -g custom' 2>/dev/null)"
    RESTART_SETTINGS="$(R 'sudo -n systemsetup -getrestartpowerfailure' 2>/dev/null)"
    UPDATE_INSTALL="$(R 'sudo -n defaults read /Library/Preferences/com.apple.SoftwareUpdate AutomaticInstallMacOSUpdates' 2>/dev/null)"
    UPDATE_DOWNLOAD="$(R 'sudo -n defaults read /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload' 2>/dev/null)"
    POWER_SOURCES_OK=0
    if awk '
      function check_source() {
        if (autorestart != "1" || powernap != "0" || sleep_value != "0" || disksleep != "0") bad = 1
      }
      /^[[:space:]]*(Battery|AC) Power:[[:space:]]*$/ {
        if (found) check_source()
        found = 1
        autorestart = powernap = sleep_value = disksleep = ""
        next
      }
      found {
        if ($1 == "autorestart") autorestart = $2
        else if ($1 == "powernap") powernap = $2
        else if ($1 == "sleep") sleep_value = $2
        else if ($1 == "disksleep") disksleep = $2
      }
      END {
        if (found) check_source()
        if (!found || bad) exit 1
      }
    ' <<< "$POWER_SETTINGS"; then POWER_SOURCES_OK=1; fi
    if [ "$POWER_SOURCES_OK" = 1 ] \
      && [ "$RESTART_SETTINGS" = 'Restart After Power Failure: On' ] \
      && [ "$UPDATE_INSTALL" = '0' ] \
      && [ "$UPDATE_DOWNLOAD" = '0' ]; then
      ok "macOS 서버 전원·재시작 기본값"
    else todo "macOS 서버 전원·재시작 기본값 적용"; fi
  else
    printf '  ⚠ macOS 서버 전원 기본값 건너뜀 — sudo -n 사용 불가\n' >&2
    todo "macOS 서버 전원·재시작 기본값 (sudo 필요)"
  fi
else
  if R 'sudo -n true' >/dev/null 2>&1; then
    if R 'sudo -n pmset -a autorestart 1 powernap 0 sleep 0 disksleep 0 && sudo -n systemsetup -setrestartpowerfailure on && sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticInstallMacOSUpdates -bool false && sudo -n defaults write /Library/Preferences/com.apple.SoftwareUpdate AutomaticDownload -bool false'; then
      ok "macOS 서버 전원·재시작 기본값 적용"
    else bad "macOS 서버 전원·재시작 기본값 적용 실패"; fi
  else
    printf '  ⚠ macOS 서버 전원 기본값 건너뜀 — sudo -n 사용 불가\n' >&2
    todo "macOS 서버 전원·재시작 기본값 (sudo 필요)"
  fi
fi
# 2. brew · docker(OrbStack)
R 'command -v brew' >/dev/null && ok "brew" || bad "brew 없음 — https://brew.sh 로 먼저 설치(사람이)"
if R 'docker info --format "{{.ServerVersion}}"' >/dev/null 2>&1; then ok "docker $(R 'docker info --format "{{.ServerVersion}} cpu={{.NCPU}} mem={{.MemTotal}}"')"; else bad "docker 없음·꺼짐 — OrbStack 을 설치·실행(사람이 · ⛔ OrbStack 내장 k8s 는 NetworkPolicy 를 집행 안 한다 · k3d 를 쓴다)"; fi
# 2b. ssh 비로그인 PATH — zsh 는 비대화형 ssh 명령에서도 ~/.zshenv 를 읽는다. 여기에 brew·docker·OrbStack 경로를 둔다.
#     그래야 `DOCKER_HOST=ssh://<호스트>` 와 원격 명령이 PATH 우회 없이 docker·k3d 를 찾는다(09-25: 기본 PATH 는 /usr/bin:/bin:/usr/sbin:/sbin 뿐이었다).
if ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" 'command -v docker >/dev/null && command -v brew >/dev/null'; then ok "ssh 비로그인 PATH(docker·brew)"
elif [ $CHECK = 1 ]; then todo "~/.zshenv 에 PATH 블록(비로그인 ssh 가 docker·brew 를 찾게)"
elif [ "$(R 'basename "$SHELL"')" != "zsh" ]; then bad "기본 셸이 zsh 가 아니다 — 비로그인 PATH 를 손으로(사람이)"
else R 'grep -q ">>> elanous fleet >>>" ~/.zshenv 2>/dev/null || printf "%s\n" "# >>> elanous fleet >>> (scripts/fleet/node-setup.sh · 비로그인 ssh 가 docker·brew·k3d 를 찾게)" "export PATH=\"/opt/homebrew/bin:/usr/local/bin:\$HOME/.orbstack/bin:\$PATH\"" "# <<< elanous fleet <<<" >> ~/.zshenv'
  ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" 'command -v docker >/dev/null' && ok "ssh 비로그인 PATH (~/.zshenv 블록 추가)" || bad "~/.zshenv 를 넣었는데도 docker 를 못 찾는다"; fi
# 2c. 플릿 전용 docker 설정 — 기본 설정이 자격을 macOS 키체인(credsStore)에서 꺼내면 비대화형 ssh 에선 키체인이 잠겨 공개 이미지 받기도 막힌다(09-25 minih).
#     host_layout cache/docker-fleet = 자격 저장소 없이 «현재 컨텍스트»만 그대로 ⊕ cli-plugins(buildx) 링크 — 빠지면 옛 빌더로 떨어져 TARGETARCH 가 비고 아키텍처별 단계가 깨진다(09-25 minih). 원격 빌드(build.sh ELANOUS_BUILD_REMOTE)가 이것을 쓴다.
DOCKER_FLEET_PATH="${ELANOUS_DOCKER_FLEET_PATH:-$(cd "$ROOT" && bun -e 'import {hostPath} from "./src/worker/host-layout.ts"; console.log(hostPath("cache", {id:"docker-fleet"}))')}"
case "$DOCKER_FLEET_PATH" in *[!a-zA-Z0-9_./~-]*|*..*) bad "invalid docker fleet layout path"; exit 1 ;; esac
case "$DOCKER_FLEET_PATH" in '~/'*) ;; *) bad "invalid docker fleet layout path"; exit 1 ;; esac
DOCKER_FLEET_REMOTE="\"\$HOME/${DOCKER_FLEET_PATH#\~/}\""
if R "test -f $DOCKER_FLEET_REMOTE/config.json && DOCKER_CONFIG=$DOCKER_FLEET_REMOTE docker info >/dev/null 2>&1 && DOCKER_CONFIG=$DOCKER_FLEET_REMOTE docker buildx version >/dev/null 2>&1"; then ok "플릿 docker 설정($DOCKER_FLEET_PATH · buildx)"
elif [ $CHECK = 1 ]; then todo "$DOCKER_FLEET_PATH(키체인 없는 docker 설정)"
else R "mkdir -p $DOCKER_FLEET_REMOTE && ctx=\$(python3 -c 'import json,os;print(json.load(open(os.path.expanduser(\"~/.docker/config.json\"))).get(\"currentContext\",\"\"))' 2>/dev/null); printf '{\"currentContext\": \"%s\"}\n' \"\$ctx\" > $DOCKER_FLEET_REMOTE/config.json; [ -e $DOCKER_FLEET_REMOTE/contexts ] || ln -s ~/.docker/contexts $DOCKER_FLEET_REMOTE/contexts; [ -e $DOCKER_FLEET_REMOTE/cli-plugins ] || [ ! -d ~/.docker/cli-plugins ] || ln -s ~/.docker/cli-plugins $DOCKER_FLEET_REMOTE/cli-plugins"
  R "DOCKER_CONFIG=$DOCKER_FLEET_REMOTE docker info >/dev/null 2>&1 && DOCKER_CONFIG=$DOCKER_FLEET_REMOTE docker buildx version >/dev/null 2>&1" && ok "플릿 docker 설정 ($DOCKER_FLEET_PATH 생성 · buildx)" || bad "플릿 docker 설정으로 docker 에 못 붙는다"; fi
fi
# 3. bun — 이 맥과 «같은 판»(시험 샤딩은 판이 같아야 비교된다).
#    ⛔ 원격에 «다른 판» bun 이 이미 있으면 덮어쓰지 않는다(그 기계의 다른 일이 쓴다) — ~/.bun-<판> 에 나란히 둔다.
#    ⛔ 나란히 설치할 땐 설치기가 셸 설정에 PATH 를 덧붙여 기본 bun 을 가로채지 않게, 셸 설정 파일을 전후로 되돌린다.
FLEET_BUN="\$HOME/.bun-$BUN_VER/bin/bun"
have="$(R 'bun --version' 2>/dev/null)"; side="$(R "$FLEET_BUN --version" 2>/dev/null)"
if [ "$have" = "$BUN_VER" ]; then ok "bun $have (~/.bun)"
elif [ "$side" = "$BUN_VER" ]; then ok "bun $side (~/.bun-$BUN_VER · 기본 bun 은 ${have:-없음} 그대로)"
elif [ $CHECK = 1 ]; then todo "bun $BUN_VER 설치(기본 bun ${have:-없음} — $([ -n "$have" ] && echo '건드리지 않고 ~/.bun-'"$BUN_VER"' 에 나란히' || echo '~/.bun'))"
elif [ -z "$have" ]; then R "curl -fsSL https://bun.sh/install | bash -s bun-v$BUN_VER >/dev/null 2>&1"; [ "$(R 'bun --version')" = "$BUN_VER" ] && ok "bun $BUN_VER (설치 · ~/.bun)" || bad "bun 설치 실패"
else R "for f in .zshrc .bashrc .bash_profile .zprofile .profile .config/fish/config.fish; do [ -f \$HOME/\$f ] && cp -p \$HOME/\$f \$HOME/\$f.fleet-bak; done; curl -fsSL https://bun.sh/install | BUN_INSTALL=\$HOME/.bun-$BUN_VER bash -s bun-v$BUN_VER >/dev/null 2>&1; for f in .zshrc .bashrc .bash_profile .zprofile .profile .config/fish/config.fish; do [ -f \$HOME/\$f.fleet-bak ] && mv \$HOME/\$f.fleet-bak \$HOME/\$f; done"; [ "$(R "$FLEET_BUN --version")" = "$BUN_VER" ] && ok "bun $BUN_VER (설치 · ~/.bun-$BUN_VER · 기본 bun $have 그대로)" || bad "bun 나란히 설치 실패"; fi
if [ "$NODE_OS" = Linux ]; then linux_tools; else
# 4. Chrome (CDP 시험 레인 · 이 맥과 같은 조건)
if R 'test -d "/Applications/Google Chrome.app"'; then ok "Chrome"
elif [ $CHECK = 1 ]; then todo "Chrome 설치"
else R 'brew install --cask google-chrome >/tmp/fleet-chrome.log 2>&1' && ok "Chrome (설치)" || bad "Chrome 설치 실패 — 원격 /tmp/fleet-chrome.log"; fi
# 5. k3d
if R 'command -v k3d' >/dev/null; then ok "k3d $(R 'k3d version | head -1 | cut -d" " -f3')"
elif [ $CHECK = 1 ]; then todo "k3d 설치"
else R 'brew install k3d >/tmp/fleet-k3d.log 2>&1' && ok "k3d (설치)" || bad "k3d 설치 실패"; fi
fi
# 6. 클러스터 elanous-pool — API 를 0.0.0.0:<포트> 로 · 인증서 SAN = 호스트 이름 ⊕ tailnet 이름
TSNAME="$(R '(tailscale status --self --json 2>/dev/null || /Applications/Tailscale.app/Contents/MacOS/Tailscale status --self --json 2>/dev/null) | python3 -c "import json,sys;print(json.load(sys.stdin)[\"Self\"][\"DNSName\"].rstrip(\".\"))"' 2>/dev/null)"
if [ "$NODE_OS" = Linux ]; then linux_tsname; fi
# 5b. 노드 로컬 레지스트리 — 델타 판올림(대표 2026-09-26): 원격 빌드가 여기로 push 하면 «없는 층만» 올라가고
#     Pod 는 커밋 태그로 pull 한다(종전 `k3d image import` 는 4GB 전체를 클러스터 저장소로 매번 복사했다).
REGISTRY="${ELANOUS_FLEET_REGISTRY:-elanous-registry}"; REG_PORT="${ELANOUS_FLEET_REGISTRY_PORT:-5050}"
# ⛔ 레지스트리는 노드의 «루프백»에만 연다 — 🩸 2026-09-26: `0.0.0.0:5050` 이라 tailnet 의 누구든 인증 없이 목록·푸시가 됐다
#   (Pod 는 커밋 태그로 pull 하므로 그 태그를 덮으면 곧 공급망 위험). 노드 안 빌드는 localhost 로 푸시하고, 클러스터는 docker 내부 이름으로 받는다.
REG_BIND="$(R "docker port k3d-$REGISTRY 5000/tcp" 2>/dev/null | head -1)"
REG_DELETE_ENABLED=0
R "docker inspect --format '{{json .Config.Env}}' k3d-$REGISTRY" 2>/dev/null | grep -q 'REGISTRY_STORAGE_DELETE_ENABLED=true' && REG_DELETE_ENABLED=1
if [ -n "$REG_BIND" ]; then REG_PORT="${REG_BIND##*:}"; fi
REGISTRY_DATA_PATH='.elanous/registry-data'
REGISTRY_MIGRATE="set -eu; lock=\"\$HOME/.elanous/registry-locks/$REG_PORT.lock\"; mkdir -p \"\$HOME/.elanous/registry-locks\"; while ! mkdir \"\$lock\" 2>/dev/null; do [ -d \"\$lock\" ] || exit 2; sleep 1; done; stopped=0; release_registry_lock() { [ \"\$stopped\" = 0 ] || docker start k3d-$REGISTRY >/dev/null 2>&1 || true; rmdir \"\$lock\" 2>/dev/null || true; }; trap release_registry_lock EXIT; stage=\"\$HOME/.elanous/registry-data-migration\"; data=\"\$HOME/$REGISTRY_DATA_PATH\"; [ ! -e \"\$data\" ] || { echo 'registry data destination already exists; preserving both copies' >&2; exit 1; }; rm -rf \"\$stage\"; mkdir -p \"\$stage\"; image=\$(docker inspect --format '{{.Config.Image}}' k3d-$REGISTRY); [ -n \"\$image\" ] || { echo 'registry image could not be determined' >&2; exit 1; }; docker stop k3d-$REGISTRY >/dev/null; stopped=1; docker cp \"k3d-$REGISTRY:/var/lib/registry/.\" \"\$stage/\"; verify='import sys,tarfile,hashlib,json; t=tarfile.open(fileobj=sys.stdin.buffer,mode=\"r|*\"); print(json.dumps({(m.name[2:] if m.name.startswith(\"./\") else m.name):(\"f:\"+hashlib.sha256(t.extractfile(m).read()).hexdigest() if m.isfile() else \"d\" if m.isdir() else \"l:\"+m.linkname if m.issym() else \"x:\"+str(m.type)) for m in t},sort_keys=True,separators=(\",\",\":\")))'; src=\$(docker run --rm --volumes-from \"k3d-$REGISTRY:ro\" --entrypoint tar \"\$image\" -cf - -C /var/lib/registry . | python3 -c \"\$verify\"); dst=\$(tar -cf - -C \"\$stage\" . | python3 -c \"\$verify\"); [ -n \"\$src\" ] && [ \"\$src\" = \"\$dst\" ] || { echo 'registry data copy verification failed' >&2; exit 1; }; mv \"\$stage\" \"\$data\"; k3d registry delete $REGISTRY >/dev/null; stopped=0; k3d registry create $REGISTRY --delete-enabled --volume \"\$data:/var/lib/registry\" --port 127.0.0.1:$REG_PORT >/tmp/fleet-registry.log 2>&1; docker network connect k3d-$CLUSTER k3d-$REGISTRY 2>/dev/null || true"
if [ -n "$REG_BIND" ] && [ "${REG_BIND#127.0.0.1:}" != "$REG_BIND" ] && [ "$REG_DELETE_ENABLED" = 1 ]; then REG_PORT="${REG_BIND##*:}"; ok "레지스트리 k3d-$REGISTRY :$REG_PORT (루프백 · 삭제 지원)"
elif [ -n "$REG_BIND" ] && [ $CHECK = 1 ]; then REG_PORT="${REG_BIND##*:}"; todo "레지스트리 k3d-$REGISTRY :$REG_PORT 삭제 지원(잠금·검증 복사로 기존 데이터 마이그레이션)"
elif [ -n "$REG_BIND" ]; then REG_PORT="${REG_BIND##*:}"; R "$REGISTRY_MIGRATE" && ok "레지스트리 k3d-$REGISTRY 를 삭제 지원으로 데이터 보존 마이그레이션했다" || { bad "레지스트리 데이터 마이그레이션 실패 — 복사본은 ~/.elanous/registry-data-migration 또는 ~/.elanous/registry-data 에 보존"; exit 1; }
elif [ $CHECK = 1 ]; then todo "레지스트리 k3d-$REGISTRY :$REG_PORT 생성(루프백)"
else R "mkdir -p \"\$HOME/$REGISTRY_DATA_PATH\" && k3d registry create $REGISTRY --delete-enabled --volume \"\$HOME/$REGISTRY_DATA_PATH:/var/lib/registry\" --port 127.0.0.1:$REG_PORT >/tmp/fleet-registry.log 2>&1" && ok "레지스트리 k3d-$REGISTRY :$REG_PORT (생성 · 루프백 · 삭제 지원)" || { bad "레지스트리 생성 실패 — 원격 /tmp/fleet-registry.log"; exit 1; }
# ⛔ 레지스트리는 클러스터 네트워크에도 붙어 있어야 Pod 가 `k3d-<레지스트리>` 이름을 푼다 — 🩸 2026-09-26: 루프백으로 다시 만든 레지스트리가
#   `bridge` 에만 붙어 kubelet 이 `lookup k3d-elanous-registry: no such host` → Pod `ImagePullBackOff`(🅕 첫 Pod 사용에서 발견). 멱등.
[ $CHECK = 1 ] || R "docker network inspect k3d-$CLUSTER >/dev/null 2>&1 && (docker network connect k3d-$CLUSTER k3d-$REGISTRY 2>/dev/null || true)" >/dev/null 2>&1
fi
# 🪞 호스트 git 미러(대표 09-29) — Pod 는 GitHub 대신 이 미러에서 clone 한다(`ELANOUS_POD_HOST_MIRROR` · #21929).
#   bare 미러 = 원격 ~/mirror/elanous-agent.git(없으면 만든다 · 갱신은 이 맥의 크론이 push). 클러스터 노드에 읽기 전용으로 붙인다.
MIRROR_DIR='$HOME/mirror'; MIRROR_MOUNT=/mirror-host
if [ "$NODE_OS" = Linux ]; then linux_mirror; else
if R "test -d ~/mirror/elanous-agent.git"; then ok "호스트 git 미러 ~/mirror/elanous-agent.git"
elif [ $CHECK = 1 ]; then todo "호스트 git 미러 ~/mirror/elanous-agent.git 생성(git init --bare) ⊕ 이 맥에서 첫 push"
else R "mkdir -p ~/mirror && git init -q --bare ~/mirror/elanous-agent.git" && ok "호스트 git 미러 (생성 · 첫 push 는 이 맥 크론)" || { bad "미러 생성 실패"; exit 1; }; fi
fi
# 클러스터가 그 레지스트리를 쓰나 ⊕ 미러가 붙어 있나 — 둘 중 하나라도 아니면(옛 클러스터) 돌고 있는 Job 이 없을 때만 다시 만든다.
#   ⛔ k3d 는 볼륨을 «클러스터 생성 때만» 붙인다 — 붙이려면 다시 만들 수밖에 없다.
REG_WIRED=0; R "docker exec k3d-$CLUSTER-server-0 cat /etc/rancher/k3s/registries.yaml 2>/dev/null | grep -q k3d-$REGISTRY" && REG_WIRED=1
MIRROR_WIRED=0; R "docker exec k3d-$CLUSTER-server-0 test -d $MIRROR_MOUNT/elanous-agent.git" && MIRROR_WIRED=1
[ $MIRROR_WIRED = 1 ] || { [ $REG_WIRED = 1 ] && REG_WIRED=0 && MIRROR_ONLY=1; }
if R "k3d cluster list $CLUSTER" >/dev/null 2>&1 && [ $REG_WIRED = 0 ]; then
  # «실행 중»만 센다 — 실패로 끝난 Job 은 Complete 가 아니어도 도는 것이 아니다(09-29: `grep -vc Complete` 는 Failed 까지 세서 영원히 0 이 안 됐다).
  RUNNING="$(R "KUBECONFIG=\$(k3d kubeconfig write $CLUSTER) kubectl get jobs -A -o jsonpath='{range .items[*]}{.status.active}{\"\\n\"}{end}' 2>/dev/null | awk '\$1>0' | wc -l | tr -d ' '" 2>/dev/null | tail -1)"; RUNNING="${RUNNING:-0}"
  if [ $CHECK = 1 ]; then todo "클러스터 $CLUSTER 가 $([ "${MIRROR_ONLY:-0}" = 1 ] && echo "미러($MIRROR_MOUNT)를 안 붙였다" || echo "레지스트리를 안 쓴다") — 다시 만든다(도는 Job ${RUNNING:-?}개)"
  elif [ "${RUNNING:-0}" != "0" ]; then bad "클러스터 $CLUSTER 를 다시 만들어야 하는데 도는 Job 이 ${RUNNING}개 — 끝난 뒤 다시"; exit 1
  else R "k3d cluster delete $CLUSTER >/dev/null 2>&1" && ok "클러스터 $CLUSTER (레지스트리 연결 위해 지움)"; fi
fi
if R "k3d cluster list $CLUSTER" >/dev/null 2>&1; then ok "클러스터 $CLUSTER"
elif [ $CHECK = 1 ]; then todo "클러스터 $CLUSTER 생성($K3S_IMAGE · API :$API_PORT · SAN $HOST ${TSNAME:-} · 레지스트리 k3d-$REGISTRY:$REG_PORT)"
else
  SAN="--k3s-arg --tls-san=$HOST@server:0"; [ -n "$TSNAME" ] && SAN="$SAN --k3s-arg --tls-san=$TSNAME@server:0"
  R "k3d cluster create $CLUSTER --image $K3S_IMAGE --no-lb --api-port 0.0.0.0:$API_PORT $SAN --registry-use k3d-$REGISTRY:$REG_PORT --volume $MIRROR_DIR:$MIRROR_MOUNT:ro@server:0 --wait --timeout 300s >/tmp/fleet-k3d-create.log 2>&1" && ok "클러스터 $CLUSTER (생성 · 레지스트리 k3d-$REGISTRY)" || { bad "클러스터 생성 실패 — 원격 /tmp/fleet-k3d-create.log"; exit 1; }
fi
# 7. 이 맥 kubeconfig 에 컨텍스트 pool-<호스트>
# ⛔ «있다»로 끝내지 않는다 — 클러스터를 다시 만들면 인증서가 바뀌어 옛 컨텍스트가 x509 로 죽는다(2026-09-26 msb1:
#   monad-pool → elanous-pool 재생성 뒤 «✓ 컨텍스트» 라 말하고 모든 kubectl 이 실패했다). 붙는지까지 잰다.
CTX_STATE=absent
if kubectl config get-contexts -o name 2>/dev/null | grep -qx "$CTX"; then
  if kubectl --context "$CTX" version --request-timeout=8s >/dev/null 2>&1; then CTX_STATE=ok; else CTX_STATE=stale; fi
fi
if [ $CTX_STATE = ok ]; then ok "kubeconfig 컨텍스트 $CTX"
elif [ $CHECK = 1 ]; then todo "kubeconfig 에 $CTX $([ $CTX_STATE = stale ] && echo '갱신(붙지 않는다 — 인증서가 바뀌었다)' || echo '추가')"
else
  if [ $CTX_STATE = stale ]; then
    # 병합은 «앞 파일이 이긴다» — 옛 항목을 먼저 지워야 새 인증서가 들어간다.
    cp ~/.kube/config ~/.kube/config.bak-fleet-"$HOST"-stale-"$(date +%Y%m%d%H%M%S)"
    kubectl config delete-context "$CTX" >/dev/null 2>&1; kubectl config delete-cluster "$CTX" >/dev/null 2>&1; kubectl config delete-user "admin@$CTX" >/dev/null 2>&1
  fi
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  R "k3d kubeconfig get $CLUSTER" > "$TMP/kc.yaml" || { bad "kubeconfig 못 받음"; exit 1; }
  python3 - "$TMP/kc.yaml" "$HOST" "$API_PORT" <<'PY'
import re, sys
p, host, port = sys.argv[1:]
s = open(p).read()
s = re.sub(r'server: https://[^\n]+', f'server: https://{host}:{port}', s)
s = s.replace('k3d-elanous-pool', f'pool-{host}')
open(p, 'w').write(s)
PY
  cp ~/.kube/config ~/.kube/config.bak-fleet-"$HOST"-"$(date +%Y%m%d%H%M%S)"
  KUBECONFIG=~/.kube/config:"$TMP/kc.yaml" kubectl config view --flatten > "$TMP/merged.yaml" && chmod 600 "$TMP/merged.yaml" && mv "$TMP/merged.yaml" ~/.kube/config && ok "kubeconfig 컨텍스트 $CTX (추가 · 현재 컨텍스트는 그대로)" || bad "kubeconfig 병합 실패"
fi
# 8. 네임스페이스 ⊕ 격리 정책
apply_base() {
  if [ "$CHECK" = 1 ]; then
    if ! kubectl --context "$CTX" --request-timeout=10s get ns elanous-test >/dev/null 2>&1; then
      todo "base.yaml ⊕ policy-internet.yaml 적용"
    elif kubectl --context "$CTX" diff -f "$ROOT/docker/h1/base.yaml" -f "$ROOT/docker/h1/policy-internet.yaml" >/dev/null 2>&1; then
      ok "elanous-test 네임스페이스 ⊕ 정책"
    else
      local diff_status=$?
      if [ "$diff_status" = 1 ]; then todo "base.yaml ⊕ policy-internet.yaml 적용"
      else todo "base.yaml ⊕ policy-internet.yaml 적용 (못 쟀다)"; fi
    fi
    return
  fi

  local attempts=0 output retries
  while [ "$attempts" -lt 6 ]; do
    attempts=$((attempts+1))
    if output=$(kubectl --context "$CTX" apply -f "$ROOT/docker/h1/base.yaml" -f "$ROOT/docker/h1/policy-internet.yaml" 2>&1); then
      retries=$((attempts-1))
      if [ "$retries" -eq 0 ]; then ok "elanous-test 네임스페이스 ⊕ 정책 (적용)"
      else ok "elanous-test 네임스페이스 ⊕ 정책 (적용 · 재시도 $retries)"; fi
      return
    fi
    if [[ "$output" != *'serviceaccount "default" not found'* ]] || [ "$attempts" -eq 6 ]; then
      [ -z "$output" ] || printf '%s\n' "$output" >&2
      bad "적용 실패 (재시도 $((attempts-1)))"
      return
    fi
    sleep "${FLEET_APPLY_RETRY_SLEEP:-5}"
  done
}
apply_base
# 9. 판 대조 — k3s · 노드 준비
# DNS: coredns Ready 와 격리 네임스페이스 Pod 안에서 서비스 이름 풀이를 각각 확인한다.
DNS_READY="$(kubectl --context "$CTX" --request-timeout=10s -n kube-system get deployment coredns -o jsonpath='{.status.readyReplicas}/{.spec.replicas}' 2>/dev/null)"
DNS_NAME="elanous-dns-check-$$"
if [[ "$DNS_READY" =~ ^[1-9][0-9]*/[1-9][0-9]*$ ]] && [ "${DNS_READY%/*}" = "${DNS_READY#*/}" ]; then
  DNS_MANIFEST="$(printf '{"apiVersion":"v1","kind":"Pod","metadata":{"name":"%s","namespace":"elanous-test"},"spec":{"restartPolicy":"Never","activeDeadlineSeconds":40,"automountServiceAccountToken":false,"containers":[{"name":"dns","image":"busybox:1.36","command":["nslookup","kubernetes.default.svc.cluster.local"],"resources":{"requests":{"cpu":"10m","memory":"16Mi"},"limits":{"cpu":"100m","memory":"64Mi"}}}]}}' "$DNS_NAME")"
  if ! printf '%s' "$DNS_MANIFEST" | kubectl --context "$CTX" --request-timeout=10s create -f - >/dev/null 2>&1; then bad "dns 점검 Pod 생성 실패 (DNS 미측정)"
  else
    kubectl --context "$CTX" --request-timeout=10s -n elanous-test wait --for=jsonpath='{.status.phase}=Succeeded' "pod/$DNS_NAME" --timeout=30s >/dev/null 2>&1
    DNS_STATE="$(kubectl --context "$CTX" --request-timeout=10s -n elanous-test get "pod/$DNS_NAME" -o jsonpath='{.status.phase}:{.status.containerStatuses[0].state.waiting.reason}' 2>/dev/null)"
    DNS_LOG="$(kubectl --context "$CTX" --request-timeout=10s -n elanous-test logs "pod/$DNS_NAME" 2>/dev/null)"
    if [[ "$DNS_STATE" = Succeeded:* ]] && [[ "$DNS_LOG" =~ Name:[[:space:]]*kubernetes\.default\.svc\.cluster\.local ]] && [[ "$DNS_LOG" =~ Address(es)?':'[[:space:]]*[^[:space:]]+ ]]; then ok "dns (coredns Ready ⊕ Pod 이름 풀이)"
    elif [[ "$DNS_STATE" = *:ImagePullBackOff || "$DNS_STATE" = *:ErrImagePull || "$DNS_STATE" = *:InvalidImageName ]]; then bad "dns 점검 이미지 확보 실패 (DNS 미측정)"
    elif [[ "$DNS_STATE" = Failed:* ]] && [[ "$DNS_LOG" =~ (can.t.resolve|server.can.t.find|connection.timed.out|no.servers.could.be.reached|NXDOMAIN|SERVFAIL) ]] || [[ "$DNS_STATE" = Succeeded:* ]]; then bad "dns (Pod 이름 풀이 실패)"
    else bad "dns 점검 Pod 실행 실패 (DNS 미측정: ${DNS_STATE:-응답 없음})"; fi
  fi
else bad "dns (coredns Ready 아님: ${DNS_READY:-응답 없음})"; fi
kubectl --context "$CTX" --request-timeout=10s -n elanous-test delete "pod/$DNS_NAME" --ignore-not-found=true --wait=false >/dev/null 2>&1
v="$(kubectl --context "$CTX" --request-timeout=10s get nodes -o jsonpath='{.items[0].status.nodeInfo.kubeletVersion}' 2>/dev/null)"
want="${K3S_IMAGE##*:}"; want="${want/-k3s/+k3s}"
[ "$v" = "$want" ] && ok "k3s $v" || bad "k3s ${v:-응답 없음} ≠ 기대 $want"
if [ "$NODE_OS" = Linux ]; then linux_handoff; fi
echo
if [ $FAIL = 0 ] && [ $TODO -gt 0 ]; then echo "→ $HOST 할 일 $TODO — --check 없이 다시 돌리면 채운다"; exit 2
elif [ $FAIL = 0 ]; then echo "✓ $HOST 준비됨 — 풀에 넣기: ELANOUS_POD_POOL='…,$CTX@$HOST:<상한>#k3d-$REGISTRY:$REG_PORT'"; else echo "✗ $HOST 미완 — 위 ✗ 를 먼저"; fi
exit $FAIL
