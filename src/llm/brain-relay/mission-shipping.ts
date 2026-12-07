import { parseTailnetPeers, type TailnetPeer } from '../../kit/resource-facts/availability.js';
import { debug } from '../../debug/log.js';
import { resourceFacts } from '../../kit/resource-facts/index.js';
import { loadHqRelayMissionPolicy } from '../../agent-mission/hq-relay-mission.js';
import { loadShipToHqPolicy } from '../../worker/capsule-ship-to-hq.js';
import type { BrainRelayDeps } from './server.js';

const refuse = (code: string, status: number) => ({ ok: false as const, code, status });

async function readPeers(signal: AbortSignal): Promise<TailnetPeer[]> {
  const ts = Bun.spawn(['tailscale', 'status', '--json'], { stdout: 'pipe', stderr: 'ignore', signal });
  const [code, output] = await Promise.all([ts.exited, new Response(ts.stdout).text()]);
  return code === 0 ? parseTailnetPeers(output) : [];
}

async function launchShipment(input: Record<string, unknown>, signal: AbortSignal): Promise<{ head: string; url: string } | null> {
  if (!process.argv[1]) return null;
  const child = Bun.spawn([process.execPath, process.argv[1], 'mission', '__ship-relay'], {
    stdin: Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe', signal,
  });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (exit !== 0) {
    debug.log('brain.relay', 'shipment-worker-failed', { host: input.host, goalId: input.goalId, exit, detail: stderr.slice(-500) }, { level: 'warn' });
    return null;
  }
  return JSON.parse(stdout);
}

/** The relay lease can submit a mission ref only for the authenticated, active non-HQ fleet peer's checkout. */
export function makeMissionShipper(deps: {
  peers?: typeof readPeers;
  hosts?: () => readonly Pick<ReturnType<typeof resourceFacts>['hosts'][number], 'host' | 'state' | 'hq'>[];
  launch?: typeof launchShipment;
} = {}): NonNullable<BrainRelayDeps['shipMission']> {
  const active = new Set<string>();
  return async (peer, body, signal) => {
    const { host, goalId, branch, expectedHead, title, body: summary } = body;
    const { branchPrefix } = loadShipToHqPolicy(`${import.meta.dir}/../../../graphs/policies/worker-fleet.yaml`);
    if (typeof host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host) ||
        typeof goalId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(goalId) ||
        branch !== `${branchPrefix}${goalId}` || typeof expectedHead !== 'string' || !/^[a-f0-9]{40}$/.test(expectedHead) ||
        typeof title !== 'string' || !title.trim() || typeof summary !== 'string') return refuse('invalid-shipment', 400);
    const policy = loadHqRelayMissionPolicy();
    if (active.size >= policy.hqSlots || active.has(peer)) return refuse('shipment-busy', 429);
    active.add(peer);
    try {
      const gate = AbortSignal.any([signal, AbortSignal.timeout(policy.shipMs)]);
      const peers = await (deps.peers ?? readPeers)(gate);
      if (!peers.some(p => p.hostName === host && p.ips.includes(peer))) return refuse('shipment-peer-mismatch', 403);
      const hosts = deps.hosts?.() ?? resourceFacts().hosts;
      if (!hosts.some(h => h.host === host && h.state === 'active' && h.hq !== true)) return refuse('shipment-peer-mismatch', 403);
      gate.throwIfAborted();
      const receipt = await (deps.launch ?? launchShipment)({ host, goalId, branch, expectedHead, title, body: summary }, gate);
      if (!receipt) return refuse('shipment-worker-failed', 502);
      if (receipt.head !== expectedHead || typeof receipt.url !== 'string') return refuse('shipment-receipt-invalid', 502);
      return { ok: true, head: receipt.head, url: receipt.url };
    } finally { active.delete(peer); }
  };
}
