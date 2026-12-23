// SPOT-TAILNET-EPHEMERAL-NODES — Retired spot peers leave no offline tailnet residue
// Drives the REAL scripts/res/spot-actuator.sh `terminate` step against fake devices (ssh · tailscale · aws · sleep stubs in
// ctx.universeRoot). A retired spot must have left the tailnet BEFORE its VM is terminated; the same script with the wait removed
// (the old fire-and-forget logout) must be caught as residue — that is the "fix off ⇒ red" half of the evidence.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const SCRIPT = join(repo, 'scripts/res/spot-actuator.sh');
const HOST = 'spot-sim-ephemeral';

function terminate(root: string, script: string, nodeDown: boolean): { status: number | null; stdout: string; order: string[] } {
  const home = mkdtempSync(join(root, 'spot-eph-'));
  const file = (n: string) => join(home, n);
  const stub = (n: string, body: string) => writeFileSync(file(n), '#!/bin/bash\n' + body + '\n', { mode: 0o755 });
  mkdirSync(file('.ssh')); // the ssh-alias block removal locks a file next to ~/.ssh/config
  stub('sleep', 'exit 0');
  // the node logs out detached: HQ sees it online for 2 more status reads, then it is gone from the tailnet
  stub('ssh', `[[ $NODE_DOWN == yes ]] && exit 255\necho ssh-logout >> "$HOME/order"; touch "$HOME/pending"`);
  stub('tailscale', `[[ "$*" == 'status --json' ]] || exit 1
    if [ -e "$HOME/pending" ] && [ ! -e "$HOME/gone" ]; then
      n=$(cat "$HOME/polls" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$HOME/polls"
      if [ $n -ge 3 ]; then touch "$HOME/gone"; echo peer-gone >> "$HOME/order"; fi
    fi
    if [ -e "$HOME/gone" ]; then echo '{"Peer":{}}'; else echo '{"Peer":{"k":{"HostName":"${HOST}","Online":true}}}'; fi`);
  stub('aws', `case "$1 $2" in
      'ec2 describe-instances') echo i-sim ;;
      'ec2 terminate-instances') echo "terminate gone=$([ -e "$HOME/gone" ] && echo yes || echo no)" >> "$HOME/order" ;;
    esac`);
  const offer = JSON.stringify({ provider: 'aws', region: 'us-east-1', joinBucket: 'sim-bucket', joinRegion: 'us-east-1' });
  try {
    const r = spawnSync('bash', [script, 'terminate', HOST, offer], {
      encoding: 'utf8', timeout: 60_000,
      env: { NODE_ENV: 'test', HOME: home, TMPDIR: home, ELANOUS_CLOUD_CLI_DIR: home, NODE_DOWN: nodeDown ? 'yes' : 'no' },
    });
    const order = existsSync(file('order')) ? readFileSync(file('order'), 'utf8').trim().split('\n') : [];
    return { status: r.status, stdout: r.stdout, order };
  } finally { rmSync(home, { recursive: true, force: true }); }
}

/** the old behaviour: detached logout, no wait — the VM is terminated while HQ still sees the node */
function withoutFix(root: string): string {
  const src = readFileSync(SCRIPT, 'utf8');
  const legacy = `timeout 15 ssh -o BatchMode=yes "$host" 'sudo nohup tailscale logout >/dev/null 2>&1 &' >/dev/null 2>&1 || true`;
  const out = src.replace(/^([ \t]+(?:\[\[ \$transport == gateway \]\] \|\| )?)tailnet_drop\b.*$/gm, `$1${legacy}`);
  if (out === src) return SCRIPT; // already the old behaviour (repair absent) — the fixed run below is what fails then
  const path = join(root, 'spot-actuator-legacy.sh');
  writeFileSync(path, out, { mode: 0o755 });
  return path;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-TAILNET-EPHEMERAL-NODES',
    title: 'Retired spot peers leave no offline tailnet residue',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'eph-'));
      try {
        const fixed = terminate(root, SCRIPT, false);
        const legacy = terminate(root, withoutFix(root), false);
        const unreachable = terminate(root, SCRIPT, true);
        ctx.recorder.event('spot.tailnet.terminate', { fixed: fixed.order, legacy: legacy.order, unreachable: unreachable.order });
        const want = '{"terminated":"' + HOST + '"}';
        // done-when 1: with the repair, the node is gone from the tailnet before the VM is terminated
        if (fixed.status !== 0 || fixed.stdout.trim() !== want) return simWorldFailure('terminate did not finish', `rc=${fixed.status} ${fixed.stdout}`);
        const wantOrder = ['ssh-logout', 'peer-gone', 'terminate gone=yes'];
        if (fixed.order.join('|') !== wantOrder.join('|')) return simWorldFailure('spot VM terminated while its tailnet node was still online (offline residue)', fixed.order.join(' → '));
        // done-when 2: the same script without the repair is caught — the node outlives the VM as an offline peer
        if (legacy.order.join('|') !== 'ssh-logout|terminate gone=no') return simWorldFailure('the scene cannot tell the repair from the old fire-and-forget logout', legacy.order.join(' → '));
        // edge: a node HQ cannot reach is not waited for — retire still terminates the VM
        if (unreachable.status !== 0 || unreachable.stdout.trim() !== want || unreachable.order.join('|') !== 'terminate gone=no') return simWorldFailure('an unreachable spot blocked its own retire', `rc=${unreachable.status} ${unreachable.order.join(' → ')}`);
        return { ok: true };
      } finally { rmSync(root, { recursive: true, force: true }); }
    },
  },
];
