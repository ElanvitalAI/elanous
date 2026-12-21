import { elanousSshCommand } from '../../instance/spawn-elanous.js';
import { brainLoginProbe } from '../../secret/codex-cli-mirror.js';
// Query the installed CLI on the worker without starting a mission or returning its output.
export const missionLaunchProbe = `${elanousSshCommand(['mission', 'run', '--usage'])} 2>/dev/null | node -e '
    const run = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (run.flags.some(f => f.startsWith("--agent "))) require("node:fs").writeSync(1, "mission_launch=ok\\n");
  ' 2>/dev/null`;

// One SSH transport. Only measurements and status bits leave the worker.
export const resourceProbes = [
  'unshare -rn true >/dev/null 2>&1 && echo userns=ok || echo userns=failed',
  `if [ -n "$M" ]; then
  (cd "$M" && bun -e 'const r=await Bun.build({entrypoints:["./src/kit/tsc-radius/live.ts"],target:"bun"}); if(!r.success) process.exit(1)' >/dev/null 2>&1) && echo build_smoke=ok
  (cd "$M" && ELANOUS_TSC_SLOTS=1 bun -e 'import {withTscSlot} from "./src/kit/tsc-radius/live.ts"; if(withTscSlot("affected","HEAL",()=>true,undefined,"tsc",0)!==true) process.exit(1)' >/dev/null 2>&1) && echo tsc_slot=ok
fi`,
  `echo "root_free_kb=$(df -Pk / | awk 'NR==2 {print $4}')"`,
  `dev() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $1}'; }
D=$(dev "$HOME/fleet-work")
# TMPDIR unset in the probe shell = the job launcher decides it (12-21 aws5: fleet-work on /data, probe shell TMPDIR unset → false fail)
[ -n "$D" ] && [ "$D" != "$(dev /)" ] && { [ -z "\${TMPDIR:-}" ] || [ "$D" = "$(dev "$TMPDIR")" ]; } && echo data_disk=ok`,
  `B="$HOME/mirror/elanous-agent.git"
if [ -n "$R" ] && [ -w "$B/objects" ] && [ -w "$B/refs" ] && [ "$(git -C "$B" rev-parse --is-bare-repository 2>/dev/null)" = true ]; then
  git -C "$B" rev-parse --verify -q "refs/heads/main^{commit}" >/dev/null &&
  # A dry run misses receive-hook failures. Send only an empty blob and remove only our own ref.
  (ref=refs/elanous/readiness/$(node -p 'require("crypto").randomUUID()') &&
   oid=$(git -C "$R" hash-object -w --stdin </dev/null) &&
   git -C "$R" push --no-verify "$B" "$oid:$ref" &&
   git -C "$B" update-ref -d "$ref" "$oid") >/dev/null 2>&1 && echo gate_mirror=ok
fi`,
  `if [ -n "$M" ]; then
  (W=$(mktemp -d) || exit 1
   git -C "$M" worktree add -q --detach --no-checkout "$W" HEAD || { rmdir "$W"; exit 1; }
   trap 'git -C "$M" worktree remove --force "$W"' EXIT
   ln -s "$M/node_modules" "$W/node_modules" && cd "$W" &&
   node -e 'require("node-pty").spawn("/bin/sh",["-c","exit 0"]).onExit(e=>process.exit(e.signal ? 1 : e.exitCode))'
  ) >/dev/null 2>&1 && echo pty_spawn=ok
fi`,
  'gh auth status >/dev/null 2>&1 && echo gh_auth=ok',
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
' 2>/dev/null`,
];
