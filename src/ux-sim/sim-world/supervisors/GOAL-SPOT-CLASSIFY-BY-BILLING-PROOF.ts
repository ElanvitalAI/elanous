import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { readinessRemedy, readinessReplaceOf } from '../../../kit/host-readiness/index.js';
import { loadOnboardDone } from '../../../kit/onboard-done/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { emptyFleet, guardSpot, loadSpotPolicy, nodeRetire, nodeStatus, poolBodies, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// No child processes. setsid, double-fork, sync-busy, process reaper, Windows and inherited-fd are N/A.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-CLASSIFY-BY-BILLING-PROOF',
  title: 'Only spot billing permits automatic replacement and retirement',
  async run({ universeRoot: root }) {
    const policy = loadSpotPolicy(), done = loadOnboardDone(), contract = loadReadinessContract();
    const now = new Date('2026-12-21T00:00:00Z'), at = now.toISOString();
    const old = new Date(+now - (contract.lifecycle!.get('spot-vm')!.replaceAfterMin! + 1) * 60_000).toISOString();
    const fixed = 'spot-sim-fallback', spot = 'sim-burst', local = 'spot-sim-owned';
    const actor = (kind: string, host: string, meta: Record<string, unknown>) => ({
      id: kind + ':' + host, host, kind, declaredState: 'live', state: 'live', reason: null,
      meta: { readiness: { at: old, verdict: 'not-ready', failed: ['base'], passed: [] }, ...meta },
    });
    const { hosts } = resolveFacts({ ledger: null, policy: null, now, actors: [
      actor('vm', fixed, { billing: 'on-demand' }),
      actor('host', fixed, { preemptible: true, tags: ['billing:spot'] }),
      actor('vm', spot, { market: 'spot' }),
      actor('host', local, { tags: ['billing:owned'] }),
    ] });
    const remedy = (host: string) => readinessRemedy(hosts.find(h => h.host === host)!, done, contract);
    const replace = readinessReplaceOf(hosts, done, contract, +now);
    if (remedy(fixed).kind !== 'fixed-vm' || remedy(fixed).remedy !== 'repair' || remedy(local).kind !== 'host'
      || remedy(spot).kind !== 'spot-vm' || Object.keys(replace).join() !== spot)
      return simWorldFailure(JSON.stringify({ fixed: remedy(fixed), local: remedy(local), spot: remedy(spot), replace }));

    const worker = (host: string, market: SpotWorker['market']): SpotWorker => {
      const offer = policy.offers.find(o => o.market === market)!;
      return { ...offer, host, offerId: offer.id, instanceId: host, publicIp: null, tailnetIp: null,
        hourlyUsd: offer.maxHourlyUsd, state: 'ready', launchedAt: old, stateAt: old };
    };
    const fleet = emptyFleet();
    fleet.workers.push(worker(fixed, 'on-demand'), worker(spot, 'spot'));
    const candidates = guardSpot(fleet, { at, monthSpendUsd: 0, autoscale: null, leases: [], load: {},
      readinessReplace: { ...replace, [fixed]: 'stale replacement' } }, policy, now);
    const retire = candidates.filter(c => c.allowed && c.action === 'retire').map(c => c.host);
    if (retire.join() !== spot || poolBodies(fleet).map(b => b.host).join() !== spot)
      return simWorldFailure(JSON.stringify({ retire, pool: poolBodies(fleet) }));

    // Replay an old decision after billing was corrected, before any lifecycle or cloud call.
    saveFleet({ root, now }, fleet);
    const dir = join(root, 'spot-workers');
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at, monthSpendUsd: 0, autoscale: null, leases: [], load: {}, runRateUsd: 0 }));
    nodeStatus({ root, now, policy } as SpotDeps);
    const status = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8'));
    if (status.spot !== 1 || status.ready !== 1 || status.spotUsdH !== fleet.workers[1]!.hourlyUsd
      || status.onDemandUsdH !== fleet.workers[0]!.hourlyUsd) return simWorldFailure(JSON.stringify(status));
    writeFileSync(join(dir, 'decision.json'), JSON.stringify({ choice: 'retire', host: fixed }));
    const dispatched: string[] = [];
    const result = await nodeRetire({ root, now, policy, lifecycleIdle: async (host: string) => { dispatched.push(host); } } as SpotDeps);
    if (dispatched.length || result.outcome !== 'ok' || !Array.isArray(result.done) || result.done.length)
      return simWorldFailure(JSON.stringify({ dispatched, result }));
    return { ok: true };
  },
}];
