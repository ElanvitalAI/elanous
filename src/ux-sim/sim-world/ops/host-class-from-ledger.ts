// HOST-CLASS-FROM-LEDGER scene — «spot» and «paid» are what the world ledger row says, never a name shape or a list in code.
// Real code under test: isSpotHost · bootPushBlocks · meshPeersFromWorld · onDemandWorkers · isPaid · spotRowTags (shipped policy).
//   C1 a new paid VM the old code list never named → paid (ledger `paid`) · the old list's shape is irrelevant
//   C2 a spot row registered without the `spot-` name (billing:spot / preemptible) → a spot everywhere (boot gate · mesh · on-demand spend)
//   C3 an owned host whose name happens to start with `spot-` → not a spot (no boot gate · a mesh peer)
//   C4 a spot row names its provider (`cloud:<provider>` from its own offer) → reconcile needs no name prefix
import { bootPushBlocks } from '../../../kit/resource-facts/boot-quarantine.js';
import { isSpotHost } from '../../../kit/resource-facts/spot-host.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { isPaid } from '../../../guardian-agent/hosts.js';
import { loadSpotPolicy, onDemandWorkers, spotRowTags } from '../../../res-graphs/spot-workers.js';
import { meshPeersFromWorld } from '../../../res-graphs/worker-mesh.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const row = (host: string, over: Partial<HostFact> = {}): HostFact => ({
  host, roles: ['gate', 'test'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 10, ncpu: 8, note: null, source: 'ledger', ...over,
} as HostFact);

export function hostClassScene() {
  const paidNew = row('vm-fresh-paid', { paid: true, paidApproved: true });
  const spotUnnamed = row('worker-ephemeral-7', { preemptible: true, tags: ['billing:spot'], paid: true, paidApproved: true, bootPush: 'missing' });
  const ownedSpotShaped = row('spot-shaped-owned', { tags: ['billing:owned'], bootPush: 'missing' });
  const facts = [paidNew, spotUnnamed, ownedSpotShaped];
  const policy = loadSpotPolicy();
  const vm = (host: string) => ({ host, status: 'running', hourlyUsd: 1, inMap: true, protect: false, provider: 'aws' });
  return {
    paid: { fresh: isPaid('vm-fresh-paid', facts), owned: isPaid('spot-shaped-owned', facts) },
    spot: { unnamed: isSpotHost('worker-ephemeral-7', facts), shaped: isSpotHost('spot-shaped-owned', facts) },
    boot: { unnamed: bootPushBlocks(spotUnnamed), shaped: bootPushBlocks(ownedSpotShaped) },
    mesh: meshPeersFromWorld(['gate', 'test'], { hosts: facts }),
    onDemand: onDemandWorkers([vm('worker-ephemeral-7'), vm('spot-shaped-owned')], [], new Set(['worker-ephemeral-7'])).map(v => v.host),
    tags: spotRowTags(policy, 'spot', 'gcp'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HOST-CLASS-FROM-LEDGER', title: 'Spot and paid come from the ledger row — a spot without the spot- name is a spot, an owned host named spot-* is not, a paid VM no code list named is paid, a spot row names its provider', async run(ctx) {
    const r = hostClassScene();
    ctx.recorder.event('host.class', r);
    const want: [string, boolean][] = [
      [`C1 paid from the ledger: ${JSON.stringify(r.paid)}`, r.paid.fresh && !r.paid.owned],
      [`C2 unnamed spot is a spot: ${r.spot.unnamed} · boot gate ${r.boot.unnamed}`, r.spot.unnamed && r.boot.unnamed === 'repository does not exist'],
      [`C3 spot-shaped owned host is not a spot: ${r.spot.shaped} · boot ${r.boot.shaped}`, !r.spot.shaped && r.boot.shaped === null],
      [`C2·C3 mesh peers = owned hosts only: ${r.mesh.join(',')}`, r.mesh.join(',') === 'vm-fresh-paid,spot-shaped-owned'],
      [`C2·C3 on-demand = not the fleet's spot: ${r.onDemand.join(',')}`, r.onDemand.join(',') === 'spot-shaped-owned'],
      [`C4 spot row names its provider: ${r.tags.join(',')}`, r.tags.includes('cloud:gcp')],
    ];
    const bad = want.filter(([, ok]) => !ok).map(([d]) => d);
    return bad.length ? simWorldFailure(bad.join('\n'), bad[0]) : { ok: true };
  } },
];
