import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostHealPolicy, runLiveHealBatch } from '../../../kit/host-liveness/host-heal-act.js';
import { hostDownAging, hostHealthTick, hostObservation, loadHostObservationPolicy, recordHostObservations, selfProbe } from '../../../kit/host-liveness/observations.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { loadActorContractPolicy } from '../../../worker/actor-register.js';

// The remote OS is fake; the complete command sent by the shipped worker is not.
export function measureTailnetRoute(root: string, host: string, lan: string, start: Date): string | null {
  mkdirSync(root, { recursive: true });
  const ledgerPath = resourceLedgerPath(root), routeFile = join(root, 'route'), log = join(root, 'remote.log');
  const heal = loadHostHealPolicy(), obs = loadHostObservationPolicy();
  recordWorldEvents([{ event: 'world-actor', at: start.toISOString(), by: 'GUARDIAN', actor: {
    id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, meta: { lanAddress: lan, registryState: 'active' },
  } }], ledgerPath);
  const absoluteTailscale = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  const prefix = `
    uname() { echo Darwin; }
    sleep() { :; }
    function ${absoluteTailscale} { printf 'tailscale %s\\n' "$*" >> "$REMOTE_LOG"; }
    tailscale() { [ "$*" = 'ip -4' ] && echo 100.70.1.9; }
    ifconfig() { printf 'utun3: flags\\n inet 100.70.1.8 netmask 0xffffffff\\nutun5: flags\\n inet 100.70.1.9 netmask 0xffffffff\\n'; }
    route() { if [ -f "$ROUTE_FILE" ]; then echo 'interface: utun5'; else echo 'interface: en0'; fi; }
    sudo() { printf 'sudo %s\\n' "$*" >> "$REMOTE_LOG"; printf '%s\\n' "$*" > "$ROUTE_FILE"; }
  `;
  const transport = (alias: string, address: string, script: string) => {
    if (alias !== host || address !== lan) return { status: 1, stdout: '', stderr: `wrong LAN target ${alias}@${address}` };
    const r = spawnSync('bash', ['-c', prefix + '\n' + script], { encoding: 'utf8', env: { ...process.env, ROUTE_FILE: routeFile, REMOTE_LOG: log } });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const tick = (now: Date) => {
    const base = { host, at: now.toISOString(), source: 'guardian:self-probe', by: 'GUARDIAN' };
    recordHostObservations([hostObservation({ ...base, signal: 'tailnet', ok: true }),
      hostObservation({ ...base, signal: 'ssh', ok: existsSync(routeFile), detail: existsSync(routeFile) ? 'connected' : 'class=tailnet-tcp-blocked' })], ledgerPath);
    const downAging = hostDownAging([{ host, health: obs.downHealth, hq: false, reason: null }], readResourceLedger(ledgerPath), [], obs, now);
    return runLiveHealBatch({ stateRoot: root, ledgerPath, now, downAging, probes: [], post: () => null }, transport)[0];
  };
  const first = tick(start);
  const retry = new Date(start.getTime() + Math.max(heal.verifyAfterMin * 60_000, loadActorContractPolicy().refreshMs));
  const blockedAfterReconnect = !existsSync(routeFile);
  const second = tick(retry);
  const commands = existsSync(log) ? readFileSync(log, 'utf8').trim() : '';
  const expectedCommands = 'tailscale down\ntailscale up\nsudo -n route add -net 100.64.0.0/10 -interface utun5';
  if (first?.step !== 'reup' || !first.ok || !blockedAfterReconnect || second?.step !== 'route' || !second.ok || commands !== expectedCommands)
    return `expected LAN reconnect and utun5 route; observed commands=${JSON.stringify(commands)}, blocked=${blockedAfterReconnect}, steps=${first?.step}/${second?.step}`;
  const tcpReachable = () => existsSync(routeFile) && readFileSync(routeFile, 'utf8').trim() === '-n route add -net 100.64.0.0/10 -interface utun5';
  let health = obs.downHealth, reason: string | null = 'host-health: ssh unreachable';
  const events: { event: string }[] = [];
  const probe = (now: Date) => selfProbe(host, obs, now, { tailnet: () => 'online', lanIp: () => lan,
    ssh: ((_cmd: string, args: string[]) => args.some(a => a.startsWith('HostName=')) || tcpReachable()
      ? { status: 0, stderr: '' } : { status: 255, stderr: 'ssh: connect to host port 22: Operation timed out' }) as never });
  for (let n = 1; n <= obs.recoverConsecutiveOk; n++) {
    const now = new Date(retry.getTime() + n * heal.verifyAfterMin * 60_000);
    hostHealthTick({ now, policy: obs, rows: () => [{ host, health, reason, hq: false }], events: () => events,
      probe: () => probe(now), record: rows => { events.push(...rows); }, write: (_host, to, why) => { health = to; reason = why; return health; } });
  }
  if (health !== obs.readyHealth) return `expected host health ${obs.readyHealth} after executed route, observed ${health}`;
  return null;
}
