// HARVEST-REGARDLESS-OF-HEALTH — who may hand finished work back to HQ.
// 12-22 16:13–16:38: five finished missions of one worker that answered normally were refused with one code for three different
// answers, once each, and became failed goals. Sending NEW work asks whether a host is fit; taking back finished work asks only:
// is this the machine it says it is, and is it one of ours. An answer HQ could not read is «ask again», never «no».
import { parseTailnetPeers, type TailnetPeer } from '../../kit/resource-facts/availability.js';
import { resourceFacts } from '../../kit/resource-facts/index.js';

export type CollectHost = Pick<ReturnType<typeof resourceFacts>['hosts'][number], 'host' | 'state' | 'hq'>;
export interface CollectDeps {
  readonly peers?: (signal: AbortSignal) => Promise<TailnetPeer[]>;
  readonly hosts?: () => readonly CollectHost[];
  /** Spot machines the guardian ever opened. A draining one has already left the resource facts, with its last work still on it. */
  readonly spots?: () => readonly string[];
}
export type CollectAnswer = { ok: true } | { ok: false; code: string; status: number; detail: string };

export async function readPeers(signal: AbortSignal): Promise<TailnetPeer[]> {
  const ts = Bun.spawn(['tailscale', 'status', '--json'], { stdout: 'pipe', stderr: 'ignore', signal });
  const [code, output] = await Promise.all([ts.exited, new Response(ts.stdout).text()]);
  return code === 0 ? parseTailnetPeers(output) : [];
}

function spotHosts(): string[] {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
  const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
  const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  return loadFleet(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())).workers.map(w => w.host);
}

/** May `peer` (its tailnet address) hand back work done on `host`? The host's health and readiness are never read here. */
export async function collectFrom(peer: string, host: string, deps: CollectDeps, signal: AbortSignal): Promise<CollectAnswer> {
  let peers: TailnetPeer[];
  try { peers = await (deps.peers ?? readPeers)(signal); }
  catch { return { ok: false, code: 'peers-unreadable', status: 503, detail: 'HQ could not read its tailnet peers' }; }
  if (!peers.length) return { ok: false, code: 'peers-unreadable', status: 503, detail: 'HQ could not read its tailnet peers' };
  if (!peers.some(p => p.ips.includes(peer)))
    return { ok: false, code: 'peer-unverified', status: 503, detail: 'HQ has no peer row for the sender yet' };
  if (!peers.some(p => p.hostName === host && p.ips.includes(peer)))
    return { ok: false, code: 'peer-mismatch', status: 403, detail: `${peer} is not ${host}` };
  let row: CollectHost | undefined;
  try { row = (deps.hosts?.() ?? resourceFacts().hosts).find(h => h.host === host); }
  catch { return { ok: false, code: 'host-unknown', status: 503, detail: 'HQ could not read its host facts' }; }
  if (row?.state === 'retired') return { ok: false, code: 'peer-mismatch', status: 403, detail: `${host} is retired` };
  if (row?.hq === true) return { ok: false, code: 'peer-mismatch', status: 403, detail: `${host} is HQ` };
  if (row?.state === 'active') return { ok: true };
  let spots: readonly string[] = [];
  try { spots = (deps.spots ?? spotHosts)(); } catch { /* unreadable = not known yet, below */ }
  if (spots.includes(host)) return { ok: true };
  if (row) return { ok: false, code: 'peer-mismatch', status: 403, detail: `${host} is ${row.state}` };
  // The facts can miss a host for one read (rebuilt ledger): 503 keeps the work on its host and the caller asks again.
  return { ok: false, code: 'host-unknown', status: 503, detail: `HQ has no row for ${host} yet` };
}
