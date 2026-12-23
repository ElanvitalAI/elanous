import { debug } from '../../debug/log.js';
import { loadHqRelayMissionPolicy, safeShipRepo } from '../../agent-mission/hq-relay-mission.js';
import { loadShipToHqPolicy } from '../../worker/capsule-ship-to-hq.js';
import { collectFrom, type CollectDeps } from './collect-peer.js';
import type { BrainRelayDeps } from './server.js';

const refuse = (code: string, status: number, detail?: string) => ({ ok: false as const, code, status, ...(detail ? { detail } : {}) });

/** A shipment step's failure as the relay may say it: one line, credentials in a URL masked, ≤ 240 chars. */
export function shipmentDetail(text: string): string {
  return text.replace(/:\/\/[^@\s/]+@/g, '://***@').replace(/\s+/g, ' ').trim().slice(0, 240);
}

async function launchShipment(input: Record<string, unknown>, signal: AbortSignal): Promise<{ head: string; url: string } | { detail: string }> {
  if (!process.argv[1]) return { detail: 'relay entry script unknown' };
  const child = Bun.spawn([process.execPath, process.argv[1], 'mission', '__ship-relay'], {
    stdin: Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe', signal,
  });
  const [exit, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  let answer: { head?: unknown; url?: unknown; error?: unknown } | null = null;
  try { answer = JSON.parse(stdout); } catch { answer = null; }
  if (exit !== 0 || !answer || typeof answer.error === 'string') {
    // the worker names its failed step on stdout ({"error": "fetch: …"}); an older worker only left a stack on stderr
    const detail = shipmentDetail(typeof answer?.error === 'string' ? answer.error : stderr.split('\n').filter(l => /error/i.test(l)).at(-1) ?? `exit ${exit}`);
    debug.log('brain.relay', 'shipment-worker-failed', { host: input.host, goalId: input.goalId, exit, detail }, { level: 'warn' });
    return { detail };
  }
  return answer as { head: string; url: string };
}

/** The relay lease can submit a mission ref only for the authenticated non-HQ fleet peer's own checkout, whatever its health. */
export function makeMissionShipper(deps: CollectDeps & { launch?: typeof launchShipment } = {}): NonNullable<BrainRelayDeps['shipMission']> {
  const active = new Set<string>();
  return async (peer, body, signal) => {
    const { host, goalId, branch, expectedHead, title, body: summary, repo } = body;
    const { branchPrefix } = loadShipToHqPolicy(`${import.meta.dir}/../../../graphs/policies/worker-fleet.yaml`);
    if (typeof host !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host) ||
        typeof goalId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(goalId) ||
        branch !== `${branchPrefix}${goalId}` || typeof expectedHead !== 'string' || !/^[a-f0-9]{40}$/.test(expectedHead) ||
        typeof title !== 'string' || !title.trim() || typeof summary !== 'string' ||
        (repo !== undefined && !safeShipRepo(repo))) return refuse('invalid-shipment', 400);
    const policy = loadHqRelayMissionPolicy();
    if (active.size >= policy.hqSlots || active.has(peer)) return refuse('shipment-busy', 429);
    active.add(peer);
    try {
      const gate = AbortSignal.any([signal, AbortSignal.timeout(policy.shipMs)]);
      const peerOk = await collectFrom(peer, host, deps, gate);
      if (!peerOk.ok) {
        debug.log('brain.relay', 'shipment-refused', { host, goalId, code: peerOk.code, detail: peerOk.detail }, { level: 'warn' });
        return refuse(`shipment-${peerOk.code}`, peerOk.status, peerOk.detail);
      }
      gate.throwIfAborted();
      const receipt = await (deps.launch ?? launchShipment)({ host, goalId, branch, expectedHead, title, body: summary, ...(repo !== undefined ? { repo } : {}) }, gate);
      if ('detail' in receipt) return refuse('shipment-worker-failed', 502, receipt.detail);
      if (receipt.head !== expectedHead || typeof receipt.url !== 'string') return refuse('shipment-receipt-invalid', 502);
      return { ok: true, head: receipt.head, url: receipt.url };
    } finally { active.delete(peer); }
  };
}
