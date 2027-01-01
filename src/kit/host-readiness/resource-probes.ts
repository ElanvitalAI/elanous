import { elanousSshCommand } from '../../instance/spawn-elanous.js';
import { brainLoginProbe } from '../../secret/codex-cli-mirror.js';
import { workLeftProbe } from './work-move.js';
import { missionPathEnv } from '../fleet-conductor/mission-path.js';
import { hostPath, hostPathShell } from '../../worker/host-layout.js';

const HARVEST_PATH = hostPath('repo');
const HARVEST_DIR = hostPathShell(HARVEST_PATH);
const HARVEST_TARGET = HARVEST_PATH.startsWith('~/') ? HARVEST_PATH.slice(2) : HARVEST_PATH;
// Resolve exactly as the mission door does; only fixed status bits leave the worker.
export const missionLaunchProbe = `(
  command -v codex >/dev/null 2>&1 && launch_path=path || launch_path=install_dirs
  ${missionPathEnv}
  if ! command -v codex >/dev/null 2>&1; then
    echo mission_launch=codex_missing
  elif usage=$(${elanousSshCommand(['mission', '--usage'])} 2>/dev/null); then
    printf "%s" "$usage" | node -e '
      let status = "usage_invalid";
      try {
        const flags = JSON.parse(require("node:fs").readFileSync(0, "utf8")).commands?.run?.flags;
        status = Array.isArray(flags) && flags.some(f => typeof f === "string" && f.startsWith("--agent "))
          ? "ok" : "agent_flag_missing";
      } catch {}
      console.log("mission_launch=" + status);
    ' 2>/dev/null
    echo "mission_launch_path=$launch_path"
  else
    echo mission_launch=usage_failed
  fi
)`;

// One SSH transport. Only measurements and status bits leave the worker.
const WORK_ROOT = '"$HOME/fleet-work"'; // the work root the disk probes measure
export const resourceProbes = [
  // Before the slot probe below, whose attempt moves a dead lock aside.
  `L="$HOME/.cache/elanous-tsc-slots/ledger.lock"; if [ -e "$L" ]; then echo "tsc_lock=$(( $(date +%s) - $(stat -c %Y "$L" 2>/dev/null || stat -f %m "$L" 2>/dev/null || date +%s) )) $(head -c 80 "$L" 2>/dev/null)"; else echo tsc_lock=none; fi`,
  'unshare -rn true >/dev/null 2>&1 && echo userns=ok || echo userns=failed',
  // The box the shell of a subagent runs in (shell-primitive/sandbox.ts). sandboxInstall below mends a server without it.
  `if [ "$(uname -s)" = Darwin ]; then sandbox-exec -p '(version 1)(allow default)' /usr/bin/true; else bwrap --ro-bind / / --dev /dev --proc /proc --unshare-all true; fi >/dev/null 2>&1 && echo bwrap=ok || echo bwrap=failed`,
  `if [ -n "$M" ]; then
  (cd "$M" && bun -e 'const r=await Bun.build({entrypoints:["./src/kit/tsc-radius/live.ts"],target:"bun"}); if(!r.success) process.exit(1)' >/dev/null 2>&1) && echo build_smoke=ok
  (cd "$M" && ELANOUS_TSC_SLOTS=1 bun -e 'import {withTscSlot} from "./src/kit/tsc-radius/live.ts"; if(withTscSlot("affected","HEAL",()=>true,undefined,"tsc",0)!==true) process.exit(1)' >/dev/null 2>&1) && echo tsc_slot=ok
fi`,
  // Root is a safety floor, not the capacity of a separate work filesystem.
  `echo "root_free_kb=$(if out=$(df -Pk / 2>/dev/null); then printf '%s\n' "$out" | awk 'NR==2 && $4 ~ /^[0-9]+$/ {print $4}'; fi)"`,
  `dev() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $1}'; }
D=$(dev ${WORK_ROOT})
[ -n "$D" ] && [ "$D" = "$(dev /)" ] && [ "$D" = "$(dev "\${TMPDIR:-/tmp}")" ] && echo root_scratch=ok
# TMPDIR unset in the probe shell = the job launcher decides it (12-21 aws5: fleet-work on /data, probe shell TMPDIR unset → false fail)
[ -n "$D" ] && [ "$D" != "$(dev /)" ] && { [ -z "\${TMPDIR:-}" ] || [ "$D" = "$(dev "$TMPDIR")" ]; } && echo data_disk=ok`,
  workLeftProbe(WORK_ROOT),
  `B="$HOME/mirror/elanous-agent.git"
if [ -n "$R" ] && [ -w "$B/objects" ] && [ -w "$B/refs" ] && [ "$(git -C "$B" rev-parse --is-bare-repository 2>/dev/null)" = true ]; then
  sha=$(git -C "$B" rev-parse --verify -q "refs/heads/main^{commit}") &&
  timestamp=$(git -C "$B" show -s --format=%ct "$sha") &&
  echo "gate_mirror_main=$sha" && echo "gate_mirror_main_epoch=$timestamp" && echo "gate_mirror_now=$(date +%s)" &&
  # A dry run misses receive-hook failures. Send only an empty blob and remove only our own ref.
  (ref=refs/elanous/readiness/$(node -p 'require("crypto").randomUUID()') &&
   oid=$(git -C "$R" hash-object -w --stdin </dev/null) &&
   git -C "$R" push --no-verify "$B" "$oid:$ref" &&
   git -C "$B" update-ref -d "$ref" "$oid") >/dev/null 2>&1 && echo gate_mirror=ok
fi`,
  // SPOT-READY-REQUIRES-DEPS-INSTALLED: no checkout node_modules (bun install never ran) is a failed probe,
  // not a silent skip — a gate lane that requires pty_spawn must not admit the host as ready.
  `if [ -z "$M" ]; then echo pty_spawn=missing:node_modules
  elif ! (cd "$M" && node -e "require('node-pty')" >/dev/null 2>&1); then echo pty_spawn=missing:node-pty
  else
  (W=$(mktemp -d) || exit 1
   git -C "$M" worktree add -q --detach --no-checkout "$W" HEAD || { rmdir "$W"; exit 1; }
   trap 'git -C "$M" worktree remove --force "$W"' EXIT
   ln -s "$M/node_modules" "$W/node_modules" && cd "$W" &&
   node -e 'require("node-pty").spawn("/bin/sh",["-c","exit 0"]).onExit(e=>process.exit(e.signal ? 1 : e.exitCode))'
  ) >/dev/null 2>&1 && echo pty_spawn=ok || echo pty_spawn=failed
  fi`,
  'gh auth status >/dev/null 2>&1 && echo gh_auth=ok',
  // HARVEST-CHECK-LOOKS-AT-THE-COPY-IT-FETCHES: HQ publishes for a host without a GitHub login by `git fetch <host>:<repo>`
  // where <repo> is hostPath('repo') (placement.remote_repo). Check that exact copy via git-upload-pack from $HOME and name the path on failure.
  `H=${HARVEST_DIR}; if ! command -v git-upload-pack >/dev/null 2>&1; then echo "hq_harvest=missing-upload-pack:${HARVEST_PATH}"; elif [ ! -e "$H" ]; then echo "hq_harvest=missing:${HARVEST_PATH}"; elif ! hq_out=$(${HARVEST_PATH.startsWith('~/') ? `git -C "$HOME" ls-remote --upload-pack=git-upload-pack "${HARVEST_TARGET}" HEAD 2>/dev/null` : `git ls-remote --upload-pack=git-upload-pack "$H" HEAD 2>/dev/null`}) || [ -z "$hq_out" ] || ! git -C "$H" rev-parse --verify -q "HEAD^{commit}" >/dev/null 2>&1; then echo "hq_harvest=unreadable:${HARVEST_PATH}"; else echo hq_harvest=ok; fi`,
  brainLoginProbe,
  missionLaunchProbe,
  `if [ -z "$DOCKER_HOST" ] && docker context inspect --format '{{.Endpoints.docker.Host}}' | grep -q "^unix:" && docker ps --filter label=app=k3d -q 2>/dev/null | grep -q .; then
  echo pod_host=ok
  echo "docker_bytes=$(docker info --format '{{.MemTotal}}' 2>/dev/null)"
fi`,
  `if [ "$(uname -s)" = Darwin ] && [ "$(stat -f %Su /dev/console)" = "$(id -un)" ] && [ "$(sysctl -n kern.hv_vmm_present)" = 0 ]; then echo desktop=ok; fi`,
  `echo "$SSH_CONNECTION" | awk 'NF==4 && $1!=$3 {print "remote_peer=ok"}'`,
  `TS=$(command -v tailscale || echo /Applications/Tailscale.app/Contents/MacOS/Tailscale)
"$TS" status --json 2>/dev/null | node -e '
const {Self:s,Peer:p}=JSON.parse(require("fs").readFileSync(0,"utf8"));
const label=x=>String(x.DNSName||"").split(".")[0].toLowerCase();
const name=label(s), peers=Object.values(p||{}).map(label), base=name.replace(/-[0-9]+$/,"");
// The OS hostname may differ from the tailnet name (12-21 minih = MacMini-Home). A collision is a -N suffix beside its base name, or a peer with the same name.
if(name && !peers.includes(name) && !(base!==name && peers.includes(base))) console.log("tailnet_name=ok");
// The HQ compares these with the address in the rental record (server-address.ts).
if(s?.TailscaleIPs?.length) console.log("tailnet_addrs="+s.TailscaleIPs.join(","));
' 2>/dev/null`,
];

/** SERVER-HAS-THE-SANDBOX (12-23: no server had bubblewrap, and every command of every subagent ended with 127). The sweep starts this after
 *  its last measurement and does not wait for it; the next sweep sees the result. The download has a limit. The install has none, because
 *  a half-done install would break the package tool. A server that cannot install it is asked again at every sweep. */
export const sandboxInstall = `if [ "$(uname -s)" = Linux ] && ! command -v bwrap >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
  nohup sh -c 'set -- -y --no-install-recommends --no-upgrade -o DPkg::Lock::Timeout=60 -o Acquire::Retries=1 bubblewrap
    timeout 120 sudo -n apt-get install --download-only "$@" && sudo -n apt-get install --no-download "$@"' </dev/null >/dev/null 2>&1 &
fi
`;
