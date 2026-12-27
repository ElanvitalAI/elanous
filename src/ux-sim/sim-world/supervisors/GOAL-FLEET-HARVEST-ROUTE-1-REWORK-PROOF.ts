import { mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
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

export async function harvestLandedProof(root: string): Promise<{ ok: true; landed: number; landRate: number | null } | { ok: false; diff: string }> {
  const dir = mkdtempSync(join(root, 'harvest-landed-'));
  try {
    const policy = route.parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8')));
    const paths = route.harvestPaths(dir, policy);
    const now = Date.now();
    const at = new Date(now).toISOString();
    const pr = 1;
    const head = 'a'.repeat(40);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {
      [pr]: { pr, state: 'pass', head, cell: null, at },
    } }));
    const conductorPolicy = loadFleetConductorPolicy();
    const passPorts = {
      prView: () => ({ state: 'OPEN', isDraft: true, head }),
      prReady: () => true,
    } as unknown as ConductorPorts;
    await nodePass({ dir, now: new Date(now), runId: 'sim-pass', policy: conductorPolicy, ports: passPorts, harvestRoute: { paths, policy } });

    const harvestPorts = {
      prView: () => ({ state: 'MERGED', isDraft: false, head }),
      mergedOnMain: () => true,
      boards: () => [],
      boardList: () => ({ cells: [] }),
      openRepairs: () => [],
      hosts: () => [],
      mail: () => false,
    } as unknown as ConductorPorts;
    nodeHarvest({ dir, now: new Date(now + 1000), runId: 'sim-harvest', policy: conductorPolicy, ports: harvestPorts, harvestRoute: { paths, policy } });

    const rows = route.readHarvestRows(paths);
    const hasLandedRow = rows.some(r => r.event === 'landed' && r.harvester === 'fleet' && r.pr === pr && r.head === head);
    if (!hasLandedRow) {
      return { ok: false, diff: `C3 nodeHarvest landed row missing: expected event=landed harvester=fleet pr=${pr} head=${head}, observed ${JSON.stringify(rows)}` };
    }
    const summary = route.summarizeHarvest(rows, now - 1, now + 2000, policy.fleetTtlMin);
    if (summary.fleet.landed !== 1 || summary.fleet.landRate !== 1) {
      return { ok: false, diff: `C3 fleet harvest KPI mismatch: expected landed=1 landRate=1, observed landed=${summary.fleet.landed} landRate=${String(summary.fleet.landRate)}` };
    }
    return { ok: true, landed: summary.fleet.landed, landRate: summary.fleet.landRate };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-HARVEST-ROUTE-1-REWORK-PROOF',
  title: 'Harvest ownership and KPI attribution across a head change',
  async run(ctx) {
    const result = await harvestProof(ctx.universeRoot);
    ctx.recorder.event('harvest.proof', result);
    if (!result.preserved || result.rate !== 0 || result.lost !== 1 || !result.unstamped) throw new Error(JSON.stringify(result));
    const landedResult = await harvestLandedProof(ctx.universeRoot);
    ctx.recorder.event('harvest.landed', landedResult);
    if (!landedResult.ok) return { ok: false, reason: landedResult.diff, diff: landedResult.diff };
    return { ok: true };
  },
}];
