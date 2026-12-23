// SUBAGENT-SPREAD. S: the first live batch of code subagents (12-22 14:22) put six goals on one host with one subscription. Q: what keeps the
// next opening small and mixed without a person watching? A: four ledger values and a ceiling that is closed whenever its row is missing.
// Observation: placed batches and holds. Decision: fleet-conductor.yaml yield.subagent_*. Recovery: a goal without room waits, its reason named.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { brainKey, type BrainSpread, type CapsulePin } from '../../../kit/fleet-conductor/account-pin.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { SimWorldScenario } from '../types.js';

type Edge = 'open' | 'closed' | 'one-host' | 'one-brain' | 'room-returns';
const ACCOUNTS = [{ payer: 'codex', account: 'a' }, { payer: 'codex', account: 'b' }, { payer: 'grok' }];

export async function spreadScene(root: string, edge: Edge) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  if (edge !== 'closed') {
    const set = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root });
    if (!set.ok) throw Error(JSON.stringify(set));
  }
  const p = loadFleetConductorPolicy(), hosts = edge === 'one-host' ? ['host-1'] : ['host-1', 'host-2', 'host-3'];
  const accounts = edge === 'one-brain' ? ACCOUNTS.slice(0, 1) : ACCOUNTS;
  const ports = {
    hosts: () => hosts, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 16 }),
    accountPin: (_host: string, spread?: BrainSpread): CapsulePin => {
      const key = (a: { payer: string; account?: string }) => brainKey(a.payer, a.account);
      const free = accounts.filter(a => !spread?.full.includes(key(a))), pick = free.find(a => !spread?.busy.includes(key(a))) ?? free[0];
      return pick ? { account: pick.account ?? null, why: 'synthetic', brain: { route: `synthetic-${key(pick)}`, ...pick } } : { account: null, why: 'all full', wait: 'all full' };
    },
    launch: () => ({ ok: true, detail: 'synthetic' }), mergedOnMain: () => false,
  } as unknown as ConductorPorts;
  const at = '2026-12-22T00:00:00.000Z';
  let d: ConductorDeps = { dir, runId: 'spread', now: new Date(at), ports,
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 1 } } };
  const goals: Record<string, GoalRow> = {};
  for (let i = 0; i < 9; i++) goals[`code-${i}`] = { id: `code-${i}`, title: `code-${i}`, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at, attempts: 0, triedHosts: [], goal: `Synthetic code ${i} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts`, isolationTags: ['verb:make'] };
  const save = (l: Ledger) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  // #52091 removed the fleet-wide canary gate; spread no longer needs a release fixture.
  save({ goals, batches: {}, pregates: {} });
  const code = (l: Ledger) => Object.values(l.batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed' && b.goals.some(g => b.scheduler?.[g]?.level === 'L2b'));
  const tick = () => { nodePlace(d); d = { ...d, now: new Date(+d.now + 60_000) }; return code(readLedger(d)); };
  tick(); let out = tick(); // the second tick must add nothing
  let added = 0;
  if (edge === 'room-returns') {
    const l = readLedger(d), done = code(l)[0], before = new Set(out.flatMap(b => b.goals));
    if (done) { done.state = 'harvested'; done.finishedAt = d.now.toISOString(); for (const id of done.goals) l.goals[id]!.status = 'done'; }
    // The first tick sent the overflow to a heavier body; new code goals arrive after the place is free.
    for (let i = 0; i < 4; i++) l.goals[`late-${i}`] = { ...goals['code-0']!, id: `late-${i}`, title: `late-${i}`, goal: `Synthetic late code ${i} in src/ux-sim/part.ts, shown by src/ux-sim/part.test.ts` };
    save(l); out = tick(); added = out.flatMap(b => b.goals).filter(id => !before.has(id)).length;
  }
  const log = readFileSync(join(dir, 'events.jsonl'), 'utf8');
  const reasons = (['subagent-code-full', 'subagent-brain-full', 'already runs its share of code subagents'] as const).filter(k => log.includes(k));
  const host = out.flatMap(b => b.goals.map(() => b.host)), brain = out.flatMap(b => b.goals.map(() => brainKey(b.brain!.payer, b.brain!.account)));
  const most = (keys: string[]) => Math.max(0, ...[...new Set(keys)].map(k => keys.filter(x => x === k).length));
  return { out: host.length, hosts: new Set(host).size, brains: new Set(brain).size, perHost: most(host), perBrain: most(brain), batch: Math.max(0, ...out.map(b => b.goals.length)),
    added, waiting: Object.values(readLedger(d).goals).filter(g => g.status === 'verified').length, reasons };
}

const CASES: Record<Edge, { id: string; title: string; ok: (r: Awaited<ReturnType<typeof spreadScene>>) => boolean }> = {
  open: { id: 'SUBAGENT-SPREAD-OPEN', title: 'Nine code goals: four subagents over two hosts and two subscriptions',
    ok: r => r.out === 4 && r.hosts >= 2 && r.brains >= 2 && r.perHost <= 2 && r.perBrain <= 2 && r.batch <= 2 && r.reasons.includes('subagent-code-full') },
  closed: { id: 'SUBAGENT-SPREAD-CLOSED-BY-DEFAULT', title: 'No ceiling row: no code subagent starts', ok: r => r.out === 0 },
  'one-host': { id: 'SUBAGENT-SPREAD-ONE-HOST', title: 'One host: two subagents, the rest wait and say why',
    ok: r => r.out === 2 && r.waiting === 7 && r.reasons.includes('already runs its share of code subagents') },
  'one-brain': { id: 'SUBAGENT-SPREAD-ONE-SUBSCRIPTION', title: 'One subscription: two subagents, the rest wait and say why',
    ok: r => r.out === 2 && r.waiting === 7 && r.reasons.includes('subagent-brain-full') },
  'room-returns': { id: 'SUBAGENT-SPREAD-ROOM-RETURNS', title: 'A finished batch gives its places back', ok: r => r.out === 4 && r.added >= 1 && r.perHost <= 2 && r.perBrain <= 2 },
};
export const simWorldScenarios: readonly SimWorldScenario[] = (Object.keys(CASES) as Edge[]).map(edge => ({ id: CASES[edge].id, title: CASES[edge].title,
  async run(ctx) { const r = await spreadScene(ctx.universeRoot, edge); return CASES[edge].ok(r) ? { ok: true as const } : { ok: false as const, reason: 'spread contract failed', diff: JSON.stringify(r) }; } }));
