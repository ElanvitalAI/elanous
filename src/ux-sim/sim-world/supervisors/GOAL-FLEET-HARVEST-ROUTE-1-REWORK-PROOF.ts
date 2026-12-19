import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePass, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import * as route from '../../../kit/fleet-harvest-route/index.js';
import type { SimWorldScenario } from '../types.js';

export async function harvestProof(root: string) {
  const dir = mkdtempSync(join(root, 'harvest-'));
  try {
    const policy = route.parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
    const paths = route.harvestPaths(dir, policy);
    const now = Date.now();
    const at = new Date(now).toISOString();
    const pr = 1;
    const head = 'a'.repeat(40);
    const next = head.slice(1) + 'b';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {
      [pr]: { pr, state: 'pass', head, cell: null, at },
    } }));
    let claimed = false;
    const ports = {
      prView: () => ({ state: 'OPEN', isDraft: true, head }),
      prReady: () => {
        claimed = route.readEnvelope(paths, pr)?.head === head &&
          route.readHarvestRows(paths).some(r => r.event === 'claim' && r.granted && r.head === head);
        route.writeEnvelope(paths, { pr, head: next, at, cell: null, receipt: null, missing: [] });
        return true;
      },
    } as unknown as ConductorPorts;
    await nodePass({ dir, now: new Date(now), runId: 'sim', policy: loadFleetConductorPolicy(), ports, harvestRoute: { paths, policy } });
    const updated = route.readEnvelope(paths, pr);
    const old = new Date(now - policy.fleetTtlMin * 60_000).toISOString();
    const row = { at, pr, head, harvester: 'fleet' as const };
    const summary = route.summarizeHarvest([
      { ...row, at: old, event: 'ready' }, { ...row, event: 'landed' },
      { ...row, head: next, at: old, event: 'envelope' },
      { ...row, pr: pr + 1, event: 'ready' },
    ], now, now + 1, policy.fleetTtlMin);
    const lock = join(paths.claims, pr + '.lk');
    const release = route.acquireMutex(lock, now, policy);
    const expired = new Date(now - (policy.mutexStaleSec + 1) * 1000);
    utimesSync(join(lock, readdirSync(lock)[0]!), expired, expired);
    const successor = route.acquireMutex(lock, now, policy);
    release?.();
    const preserved = !!release && !!successor && !route.acquireMutex(lock, now, policy);
    successor?.();
    return { preserved, rate: summary.fleet.landRate, lost: summary.lost,
      unstamped: claimed && updated?.head === next && !updated.readiedAt };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-HARVEST-ROUTE-1-REWORK-PROOF',
  title: 'Harvest ownership and KPI attribution across a head change',
  async run(ctx) {
    const result = await harvestProof(ctx.universeRoot);
    ctx.recorder.event('harvest.proof', result);
    if (!result.preserved || result.rate !== 0 || result.lost !== 1 || !result.unstamped) throw new Error(JSON.stringify(result));
    return { ok: true };
  },
}];
