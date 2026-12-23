// HARD-GOAL-SHARE. S: a fleet that is only given easy cells shows that easy cells work. Q: who makes sure hard ones are tried, without letting
// them take the line? A: every n-th code subagent takes a cell marked `Difficulty: hard`, a few at once. Observation: placed batches.
// Decision: fleet-conductor.yaml yield.subagent_hard_*. Recovery: when no hard cell can go, the ordinary one goes and the event says why.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickCandidates } from '../../../kit/fleet-conductor/index.js';
import { nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'turn' | 'cap' | 'none' | 'off';

export async function hardScene(root: string, edge: Edge) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const set = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root });
  if (!set.ok) throw Error(JSON.stringify(set));
  const p = loadFleetConductorPolicy(), at = Date.parse('2026-12-22T00:00:00.000Z');
  // The mark is read from the cell's own text, the way the board hands it over.
  const marked = pickCandidates('sim', [{ id: 'CELL', title: 'CELL', status: 'yellow', priority: 'P0', body: 'What and why.\nDifficulty: hard' }] as never, new Set(), p, 1)[0]?.difficulty;
  let n = 0;
  const ports = { hosts: () => ['host-1', 'host-2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 262144, freeRamMb: 262144, cpus: 64 }),
    accountPin: () => ({ account: null, why: 'synthetic', brain: { route: `synthetic-${++n}`, payer: `payer-${n}` } }), launch: () => ({ ok: true, detail: 'synthetic' }), mergedOnMain: () => false } as unknown as ConductorPorts;
  const base: ConductorDeps = { dir, runId: 'hard', now: new Date(at), ports, policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 },
    yield: { ...p.yield, subagentShare: 1, subagentCodeMax: 1, subagentBatchMax: 1, subagentHostMax: 9, subagentBrainMax: 9, subagentHardEvery: edge === 'off' ? 0 : 5, subagentHardMax: edge === 'cap' ? 1 : 2 } } };
  const goal = (id: string, difficulty?: 'hard'): GoalRow => ({ id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at: new Date(at).toISOString(), attempts: 0, triedHosts: [], goal: `Implement ${id} in src/example/change.ts and verify src/example/change.test.ts`, isolationTags: ['verb:make'], ...(difficulty ? { difficulty } : {}) });
  const save = (l: unknown) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  save({ goals: {}, batches: {}, pregates: {} });
  const order: string[] = [];
  for (let i = 0; i < 12; i++) {
    const l = readLedger(base);
    // Only one ordinary and one hard cell stand in line each time, so nothing but the turn decides which one a subagent gets.
    for (const g of Object.values(l.goals)) if (g.status === 'verified') delete l.goals[g.id];
    l.goals[`easy-${i}`] = goal(`easy-${i}`); if (edge !== 'none') l.goals[`hard-${i}`] = goal(`hard-${i}`, 'hard');
    save(l);
    const d = { ...base, now: new Date(at + i * 60_000), policy: { ...base.policy, yield: { ...base.policy.yield, subagentCodeMax: 1 + Object.values(l.batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed').length } } };
    nodePlace(d);
    const after = readLedger(d);
    for (const b of Object.values(after.batches)) if (b.executionPath === 'subagent' && !order.includes(b.goals[0]!)) {
      order.push(b.goals[0]!);
      // In the cap scene a hard cell never finishes, so the next hard turn finds the limit taken.
      if (edge !== 'cap' || !b.goals[0]!.startsWith('hard')) { b.state = 'harvested'; b.finishedAt = d.now.toISOString(); after.goals[b.goals[0]!]!.status = 'done'; }
    }
    save(after);
  }
  const log = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(x => JSON.parse(x) as { kind: string; why?: string });
  return { marked, order: order.map(id => id[0]).join(''), none: [...new Set(log.filter(e => e.kind === 'subagent-hard-goal-none').map(e => e.why))] };
}

const CASES: Record<Edge, { title: string; order: string; none: string[] }> = {
  turn: { title: 'Every fifth code subagent takes a cell marked hard', order: 'eeeeheeeehee', none: [] },
  cap: { title: 'A hard cell still running at the limit: ordinary work goes on and the reason is written', order: 'eeeeheeeeeee', none: ['1 hard cells are already out'] },
  none: { title: 'No hard cell ready: ordinary work goes on and the reason is written', order: 'eeeeeeeeeeee', none: ['no cell marked hard is ready'] },
  off: { title: 'The share at zero gives a subagent no hard cell', order: 'eeeeeeeeeeee', none: [] },
};
export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Edge[]).map(edge => ({ id: `HARD-GOAL-SHARE-${edge.toUpperCase()}`, title: CASES[edge].title,
  async run(ctx) {
    const r = await hardScene(ctx.universeRoot, edge), want = { marked: 'hard', order: CASES[edge].order, none: CASES[edge].none };
    return JSON.stringify(r) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason: 'hard cells were not given their turn', diff: JSON.stringify({ r, want }) };
  } }));
