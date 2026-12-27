// Done-when: the real place/harvest nodes dispatch the chosen body and re-place a lost parent batch once.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeHarvest, readLedger,
  type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { loadAssignPolicy, releaseStale } from '../../../worker/assign.js';
import { executionYield } from '../../../kit/fleet-conductor/execution-yield.js';
import { simWorldScenarios as workerScenes } from './subagent-capsule-path.js';
import type { SimWorldScenario } from '../types.js';

const parentLoss: SimWorldScenario = {
  id: 'FLEET-SUBAGENT-CAPSULE-PARENT-LOSS',
  title: 'Subagent parent loss ends the batch and re-places its goals once',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'state', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-21T00:00:00Z'); const at = now.toISOString();
    const loaded = loadFleetConductorPolicy();
    const policy = { ...loaded, yield: { ...loaded.yield, subagentShare: 1 } };
    const goals = Object.fromEntries(['first', 'second', 'third'].map(id => [id, {
      id, title: id, version: 'test', kind: 'review', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '',
      isolationTags: ['verb:watch'], status: 'verified', attempts: 0, at, triedHosts: [], goal: `Review ${id}`,
    } satisfies GoalRow]));
    // This scene measures parent-loss recovery, independently of the wave canary gate.
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {}, waveCanary: { canaries: [], released: true } }));
    let hosts = ['synthetic-original']; let dead = false;
    const launches: Array<{ host: string; ids: string[]; kind: string | undefined }> = [];
    const ports = {
      batchHost: hostname => ({ hostname, totalRamMb: 16384, freeRamMb: 16384, cpus: 16 }),
      hosts: () => hosts, accountPin: () => ({ account: null, why: 'synthetic' }),
      launch: (host, _batch, rows, _env, kind) => { launches.push({ host, ids: rows.map(g => g.id), kind }); return { ok: true, detail: 'synthetic dispatch' }; },
      readBatch: () => dead ? { died: 'batch process is no longer alive' } : null,
    } satisfies Partial<ConductorPorts>;
    const d = { dir, now, runId: 'sim', policy, ports: ports as unknown as ConductorPorts };
    nodePlace(d);
    const initial = readLedger(d); const placed = Object.values(initial.batches);
    if (!placed.length || placed.some(b => b.executionPath !== 'subagent') || launches.some(l => l.kind !== 'subagent'))
      return { ok: false, diff: 'Expected real placement to launch --kind subagent', reason: 'subagent dispatch missing' };
    const leases = fileLeaseStore(join(dir, 'writer-leases.jsonl'));
    for (const b of placed) for (const cell of b.goals) leases.append({ cell, version: 'test', seat: `fleet-batch@${b.host}#123`,
      worktree: join(dir, cell), head: 'synthetic', startedAt: at, endedAt: null, lastReceiptAt: null, lastReceipt: null });
    dead = true; nodeHarvest(d); nodeHarvest(d);
    const released = releaseStale(leases, null, +now, loadAssignPolicy()!, { host: hosts[0]!, isGone: () => dead });
    const releasedAgain = releaseStale(leases, null, +now, loadAssignPolicy()!, { host: hosts[0]!, isGone: () => dead });
    const lost = readLedger(d);
    const rates = executionYield(Object.values(lost.batches), at);
    hosts = ['synthetic-replacement']; dead = false;
    nodePlace({ ...d, now: new Date(+now + 60_000) }); nodePlace({ ...d, now: new Date(+now + 120_000) });
    const replacements = launches.filter(l => l.host === hosts[0]).flatMap(l => l.ids);
    const expected = placed.flatMap(b => b.goals);
    const ok = released.length === expected.length && releasedAgain.length === 0
      && Object.values(lost.batches).every(b => b.state === 'lost')
      && expected.every(id => lost.goals[id]?.status === 'verified' && replacements.filter(x => x === id).length === 1)
      && rates.local.review?.subagent.goals === expected.length && rates.local.review?.subagent.outputs === 0;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ lost, replacements, expected, rates,
      events: readFileSync(join(dir, 'events.jsonl'), 'utf8') }), reason: 'parent loss recovery mismatch' };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [parentLoss, {
  id: 'GOAL-FLEET-SUBAGENT-CAPSULE-PATH-PROOF', title: 'Capsule subagent worker and conductor contract',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'ops-share');
    mkdirSync(stateRoot, { recursive: true });
    const { setOpsValue } = await import('../../../kit/ops-values/door.js');
    const written = await setOpsValue({ key: 'fleet-conductor.yaml#yield.subagent_share', value: '0.5', by: 'TC', why: 'Measure subagent placement in simulation' }, { stateRoot });
    if (!written.ok) return { ok: false, reason: 'Registered subagent share write failed', diff: JSON.stringify(written) };
    const observed = loadFleetConductorPolicy(undefined, stateRoot).yield.subagentShare;
    if (observed !== 0.5) return { ok: false, reason: 'Registered subagent share was not read', diff: `Expected 0.5, observed ${observed}` };
    for (const scene of [...workerScenes, parentLoss]) {
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, scene.id) });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
}];
