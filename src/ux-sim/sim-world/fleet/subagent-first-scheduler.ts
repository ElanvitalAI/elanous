import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, nodeAutopsy, nodeExecution, readLedger, loadFleetConductorPolicy,
  type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

export async function schedulerScene(root: string, edge: 'mixed' | 'pressure' | 'storm') {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  for (const [key, value] of Object.entries({ 'scheduler.heavy_share': 0.3, 'scheduler.min_samples': 2, 'scheduler.raise_rate': 0.2, 'scheduler.lower_rate': 0.5, 'capsule.isolation.max_subagent_level': 3 })) {
    const result = await setOpsValue({ key: `capsule-isolation.yaml#${key}`, value, by: 'OP', why: 'Synthetic scheduler fixture' }, { stateRoot: root });
    if (!result.ok) throw Error(JSON.stringify(result));
  }
  const at = '2026-12-22T00:00:00.000Z'; const p = loadFleetConductorPolicy();
  const launches: { kind?: string; goals: string[]; levels: unknown[] }[] = [];
  let freeRamMb = 16384;
  const ports = {
    hosts: () => ['synthetic-host'], batchHost: hostname => ({ hostname, totalRamMb: 16384, freeRamMb, cpus: 16 }),
    accountPin: () => ({ account: null, why: 'synthetic' }),
    launch: (_host, _batch, goals, _env, kind) => { launches.push({ kind, goals: goals.map(g => g.id), levels: goals.map(g => g.isolationLevel) }); return { ok: true, detail: 'synthetic' }; },
    mergedOnMain: pr => pr !== 40, schedulerUsage: (_batch, goal) => ({ diskGb: 1, usedL3: false, adopted: goal === 'item-0' ? 'decision:synthetic' : undefined }),
  } satisfies Partial<ConductorPorts>;
  let d: ConductorDeps = { dir, runId: 'scheduler-proof', now: new Date(at),
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 1, subagentCodeMax: 1000, subagentHostMax: 1000, subagentBrainMax: 1000, subagentBatchMax: 32 } }, ports: ports as unknown as ConductorPorts };
  const goals: Record<string, GoalRow> = {};
  // Deliberately insert heavy work first; priority must only break ties inside a level.
  for (let i = 39; i >= 0; i--) goals[`item-${i}`] = { id: `item-${i}`, title: `item-${i}`, done: '',
    version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified',
    at, attempts: 0, triedHosts: [], goal: `Synthetic work ${i} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts`,
    isolationTags: [i < 26 ? 'verb:watch' : i < 32 ? 'repo:read' : i < 38 ? 'verb:make' : 'verb:execute'] };
  const save = (l: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  // #52091 removed the fleet-wide canary gate; scheduling no longer needs a release fixture.
  save({ goals, batches: {}, pregates: {} });
  if (edge === 'pressure') freeRamMb = 800;
  nodePlace(d);
  let l = readLedger(d);
  if (edge === 'pressure') {
    const ids = launches.flatMap(b => b.goals);
    return { ok: ids.length > 0 && ids.length <= 5 && launches.every(b => b.levels.every(x => x === 'L0')), launches };
  }
  const first = launches[0];
  if (!first || first.kind !== 'subagent' || first.levels.some(x => x !== 'L0')) return { ok: false, launches };
  // Completed envelopes arrive from a synthetic host; the real execution tick computes cohorts.
  for (let tick = 0; tick < 20 && Object.values(l.goals).some(g => g.status === 'verified' || g.status === 'placed'); tick++) {
    for (const b of Object.values(l.batches).filter(b => b.state === 'placed')) {
      b.state = 'harvested'; b.finishedAt = new Date(Date.parse(b.at) + 3_600_000).toISOString(); b.produced = {};
      for (const id of b.goals) { l.goals[id]!.status = 'done'; if (id === 'item-1') l.goals[id]!.greenReceipt = 'synthetic GREEN receipt'; if (!['item-0', 'item-1'].includes(id) && l.goals[id]!.isolationLevel !== 'L2b') b.produced[id] = `pr:${Number(id.split('-')[1]) + 1}`; }
    }
    save(l); nodeExecution(d); d = { ...d, now: new Date(+d.now + 3_600_000) }; nodePlace(d); l = readLedger(d);
  }
  const writable = Object.values(l.goals).filter(g => g.isolationLevel === 'L2b');
  for (const g of writable) { g.status = 'autopsy'; g.summary = 'long-run timeout'; delete l.batches[g.batch!]!.produced![g.id]; }
  const red = writable.pop()!; red.summary = 'RED test assertion failed';
  save(l); nodeAutopsy(d); l = readLedger(d);
  const once = writable.every(g => l.goals[g.id]!.isolationLevel === 'L3' && l.goals[g.id]!.attempts === 0 && l.goals[g.id]!.infraRequeues === 1);
  const redRow = l.goals[red.id]!;
  // An unnamed failure waits for the doctor; it must not spend an attempt or be re-placed as infrastructure.
  const redStayed = redRow.isolationLevel === 'L2b' && !redRow.infraRequeues && redRow.attempts === 0
    && redRow.status === 'autopsy' && redRow.cls === 'unclassified' && redRow.wait?.code === 'cause-unnamed';
  const probe = l.goals['item-0']!; probe.summary = 'workspace-tool-refused';
  for (let i = 0; i < 3; i++) { probe.status = 'autopsy'; l.goals[probe.id] = probe; save(l); nodeAutopsy(d); l = readLedger(d); Object.assign(probe, l.goals[probe.id]); }
  const bounded = probe.isolationLevel === 'L2b' && probe.infraRequeues === 2 && probe.attempts === 0;
  const beforeRetry = launches.length; nodePlace(d);
  const retried = launches.slice(beforeRetry).some(b => b.kind === 'child-harness' && b.levels.every(x => x === 'L3'));
  nodeAutopsy(d); nodeExecution(d); nodeExecution(d);
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const kpi = events.filter(e => e.kind === 'scheduler-kpi').at(-1);
  const share = launches.filter(b => b.kind === 'subagent').flatMap(b => b.goals).length / 40;
  const proposals = events.filter(e => e.kind === 'PROPOSAL' && e.action === 'raise-floor');
  const complete = new Set(launches.flatMap(b => b.goals)).size === 40;
  const ok = complete && share >= 0.7 && once && redStayed && bounded && retried && (edge !== 'storm' || proposals.length === 1)
    && kpi.cohorts.reduce((sum: number, r: any) => sum + r.success, 0) === 33 && kpi.subagentItemShare >= 0.7 && kpi.cohorts.every((r: any) => r.usablePerMemoryGbHour !== null && r.usablePerDiskGbHour !== null);
  return { ok, complete, share, once, redStayed, redRow, bounded, retried, proposals, kpi, launches };
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['mixed', 'pressure', 'storm'] as const).map(edge => ({
  id: edge === 'mixed' ? 'GOAL-CAPSULE-SUBAGENT-FIRST-SCHEDULER-PROOF' : `CAPSULE-SUBAGENT-FIRST-${edge.toUpperCase()}`,
  title: `Lightest sufficient placement: ${edge}`,
  async run(ctx) { const result = await schedulerScene(ctx.universeRoot, edge);
    return result.ok ? { ok: true as const } : { ok: false as const, reason: 'Scheduler contract failed', diff: JSON.stringify(result) }; },
}));
