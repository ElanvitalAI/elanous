// GOAL-LAUNCH-WAIT. S: on 12-22 a goal waited three hours for a slot, no row said why, and its caller ended «no PR yet». Q: does a goal nobody
// launches name its reason and get one step? A: the place node below is the shipped one over a synthetic ledger, hosts and PR list; nothing is
// launched for real. Observation: `wait` on the row and the `goal-unlaunched` event. Decision: the hold the tick named. Recovery: one goes first.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { writeGoal } from '../../../kit/fleet-conductor/index.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import { implementedAnswer, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import { repairCellContract } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

const NOW = '2026-12-21T10:47:00Z', OLD = '2026-12-21T07:00:00Z';
type Goal = Record<string, unknown> & { id: string };
const goal = (id: string, at: string, more: Record<string, unknown> = {}): Goal => ({ id, version: 'v', kind: 'implement', world: 'ops', priority: 'P0', title: 't', done: 'd', route: 'goal', why: '',
  status: 'verified', attempts: 0, at, triedHosts: [], goal: 'test', files: [], ...more });
interface Row { status: string; wait?: { code: string; why: string; since: string; hosts?: string[]; first?: true } }

/** A small fleet: place ticks over one ledger, each with its own free hosts. */
function world(dir: string, goals: Goal[], merged: string[] = [], boards: Record<string, string> = {}, hosts = ['sim-a'], broken: string[] = [], extraPorts: Partial<ConductorPorts> = {}) {
  mkdirSync(dir, { recursive: true });
  const ledger = join(dir, 'ledger.json'), launched: string[] = [];
  writeFileSync(ledger, JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
  const host = { hostname: 'sim-a', cpus: 18, load1: 5, totalRamMb: 131072, freeRamMb: 120000 };
  let n = 0;
  const tick = (free: boolean, now = NOW) => {
    const ports = { hosts: (_: string, r?: { candidates: { host: string }[] }) => r ? r.candidates.map(c => c.host) : hosts, batchHost: (hostname: string) => free ? { ...host, hostname } : { ...host, hostname, load1: 500, freeRamMb: 10 }, preemptible: () => true,
      throughput: () => ({ lands: null, target: null }), boards: () => [], accountPin: () => ({ account: null, why: 'sim' }), launch: (h: string) => { if (broken.includes(h)) return { ok: false, detail: 'ssh: connection closed by sim' }; launched.push(h); return { ok: true, detail: 'ok' }; },
      openPrs: () => [{ number: 9001, title: 'another seat', body: '', state: 'OPEN', updatedAt: NOW, files: [{ path: 'src/shared.ts' }] }], mainSubjectsRead: () => merged, crossStatus: () => new Map(Object.entries(boards)), ...extraPorts } as unknown as ConductorPorts;
    rmSync(join(dir, 'conductor.lock'), { force: true });
    nodePlace({ dir, ports, policy: loadFleetConductorPolicy(), now: new Date(now), runId: `sim-${++n}` } as ConductorDeps);
    return (JSON.parse(readFileSync(ledger, 'utf8')) as { goals: Record<string, Row> }).goals;
  };
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; codes?: Record<string, number>; goals?: { id: string }[] }).filter(e => e.kind === 'goal-unlaunched');
  return { tick, launched, events };
}

const CASES: Record<string, { title: string; run(dir: string): Promise<unknown> | unknown; ok(r: never): boolean }> = {
  'GOAL-LAUNCH-WAIT-SAYS-WHY': { title: 'A goal held by an open PR says so on its row at once; its event comes after ten minutes, once',
    run: dir => { const w = world(dir, [goal('G-OLD', OLD, { files: ['src/shared.ts'] }), goal('G-NEW', '2026-12-21T10:42:00Z', { files: ['src/shared.ts'] })]); const g = w.tick(true), one = w.events().length; w.tick(true, '2026-12-21T10:50:00Z'); const two = w.events().length; w.tick(true, '2026-12-21T10:53:00Z'); w.tick(true, '2026-12-21T10:56:00Z');
      return { old: g['G-OLD']!.wait, young: g['G-NEW']!.wait, counts: [one, two, w.events().length], events: w.events() }; },
    ok: (r: { old?: Row['wait']; young?: Row['wait']; counts: number[]; events: { codes?: Record<string, number> }[] }) => r.old?.code === 'file-lane' && r.old.since === OLD && r.young?.code === 'file-lane' && r.counts.join() === '1,1,2' && r.events[0]?.codes?.['file-lane'] === 1 },
  'GOAL-LAUNCH-WAIT-GOES-FIRST': { title: 'With every host full, the oldest goal somebody waits for goes first when room comes, ahead of the board order',
    run: async dir => {
      const w = world(dir, [...Array.from({ length: 40 }, (_, i) => goal(`G-${i}`, OLD, { rosterRank: i + 1 })), goal('ELAN-WAITED', '2026-12-21T08:00:00Z', { external: true, priority: 'P1' }), goal('ELAN-LATER', '2026-12-21T09:00:00Z', { external: true })]);
      const full = w.tick(false);
      const fleet = conductorOverflowFleet({ dir, staleMin: 5, policy: {} as never, world: 'ops', version: 'v' });
      const told = await fleet.collect('conductor:ELAN-WAITED');
      const next = w.tick(true, '2026-12-21T10:57:00Z');
      // A newly enqueued repair goal from conductorOverflowFleet has a waiting owner run too.
      const repairDir = join(dir, 'repair');
      const rw = world(repairDir, Array.from({ length: 40 }, (_, i) => goal(`G-${i}`, OLD, { rosterRank: i + 1 })), [], {}, ['sim-a'], [], {
        preemptible: () => false,
        prView: () => ({ state: 'OPEN', head: 'bf8a81db9cd4c89a2cff3ed2f794e6e891d68a65', branch: 'fleet/test', title: 'test', labels: [] }) as never,
      });
      const repairFleet = conductorOverflowFleet({ dir: repairDir, staleMin: 5, policy: {} as never, world: 'ops', version: 'v', now: () => new Date('2026-12-21T08:00:00Z'), runId: 'elan-r', repair: {
        prefix: 'LAND-REPAIR-', kind: 'land-repair', done: (pr, cls) => `#${pr} ${cls}`,
        contract: (id, pr, cls) => repairCellContract(id, pr, cls, null),
      } });
      const enq = repairFleet.enqueue({ target: 'child-harness', goal: 'PR #45578 @ bf8a81db9cd4 — refused checks: test failed\nrepo: /r\ndone when: probe:pr-ready', owner: 'elan-r', params: { elan: 'elan-r' } } as never);
      const raw = JSON.parse(readFileSync(join(repairDir, 'ledger.json'), 'utf8')) as { goals: Record<string, Goal> };
      const rGoal = raw.goals['LAND-REPAIR-45578']!;
      rGoal.status = 'verified';
      rGoal.goal = writeGoal({ id: rGoal.id, version: 'v', priority: 'P0', title: String(rGoal.title), done: String(rGoal.done), kind: 'land-repair', world: 'ops', contract: rGoal.contract as never }, 'fix checks', loadFleetConductorPolicy());
      writeFileSync(join(repairDir, 'ledger.json'), JSON.stringify(raw));
      const rFull = rw.tick(false);
      const rTold = await repairFleet.collect('conductor:LAND-REPAIR-45578');
      const rNext = rw.tick(true, '2026-12-21T10:57:00Z');
      return { held: full['ELAN-WAITED']!.wait, other: full['ELAN-LATER']!.wait, said: new Set(w.events().flatMap(e => e.goals!.map(x => x.id))).size, told: 'refused' in told ? told.refused : told.tail, after: next['ELAN-WAITED'], stillWaiting: Object.values(next).filter(g => g.status === 'verified').length,
        enqOk: enq.ok, repairHeld: rFull['LAND-REPAIR-45578']!.wait, repairTold: 'refused' in rTold ? rTold.refused : rTold.tail, repairAfter: rNext['LAND-REPAIR-45578'], repairStillWaiting: Object.values(rNext).filter(g => g.status === 'verified').length };
    },
    ok: (r: { held?: Row['wait']; other?: Row['wait']; said: number; told: string; after: Row; stillWaiting: number; enqOk: boolean; repairHeld?: Row['wait']; repairTold: string; repairAfter?: Row; repairStillWaiting: number }) => r.held?.code === 'host-room' && !!r.held.first && r.held.hosts?.[0] === 'sim-a' && r.other?.code === 'host-room' && !r.other.first
      && r.said === 42 && r.told.includes('host-room') && r.after.status === 'placed' && !r.after.wait && r.stillWaiting > 0
      && r.enqOk && r.repairHeld?.code === 'host-room' && !!r.repairHeld.first && r.repairTold.includes('host-room') && r.repairAfter?.status === 'placed' && !r.repairAfter.wait && r.repairStillWaiting > 0 },
  'GOAL-LAUNCH-WAIT-FIRST-HANDED-BACK': { title: 'A goal first in line that now waits for an open PR gives the place to the next one',
    run: dir => {
      const w = world(dir, [goal('ELAN-A', OLD, { external: true, files: ['src/shared.ts'], wait: { since: OLD, at: OLD, code: 'host-room', why: 'full', said: true, first: true } }), goal('G-JOINED', '2026-12-21T08:00:00Z', { joiners: ['goal-to-main'] })]);
      const g = w.tick(false); return { a: g['ELAN-A']!.wait, b: g['G-JOINED']!.wait };
    },
    ok: (r: { a?: Row['wait']; b?: Row['wait'] }) => r.a?.code === 'file-lane' && !r.a.first && r.b?.code === 'host-room' && !!r.b.first },
  'GOAL-LAUNCH-WAIT-LAUNCH-FAILED': { title: 'A goal whose launch failed carries the failure and its host, also when another goal was launched in the same tick',
    run: dir => {
      const goals = ['G-A', 'G-B', 'G-C'].map(id => goal(id, OLD)), all = world(join(dir, 'all'), goals, [], {}, ['sim-a'], ['sim-a']).tick(true);
      const w = world(join(dir, 'some'), goals, [], {}, ['sim-a', 'sim-b'], ['sim-a']), some = Object.values(w.tick(true));
      // Two goals compete for one slot on sim-a while sim-b holds G-1 for brain-wait (left.named() === 1 === free): G-2 must still name its real hold, never unnamed: placed.
      const competeDir = join(dir, 'compete');
      const cw = world(competeDir, [goal('G-1', OLD), goal('G-2', OLD)], [], {}, ['sim-b', 'sim-a'], [], {
        batchHost: () => null,
        resourceRoom: () => ({ cap: 1, left: 1, slots: 1 }) as never,
        accountPin: (h: string) => h === 'sim-b' ? { account: null, wait: 'over pace', why: 'sim' } : { account: null, why: 'sim' },
      });
      const competed = cw.tick(true);
      return { all: all['G-A']!.wait, launched: w.launched, placed: some.filter(g => g.status === 'placed').length, waits: some.filter(g => g.status === 'verified').map(g => g.wait),
        c1: competed['G-1'], c2: competed['G-2'] };
    },
    ok: (r: { all?: Row['wait']; launched: string[]; placed: number; waits: Row['wait'][]; c1?: Row; c2?: Row }) => r.all?.code === 'launch-failed' && r.all.why.includes('connection closed') && r.all.hosts?.join() === 'sim-a'
      && r.launched.join() === 'sim-b' && r.placed > 0 && r.waits.every(w => w && !['unnamed', 'placed'].includes(w.code))
      && r.c1?.status === 'placed' && r.c2?.status === 'verified' && r.c2.wait?.code === 'host-room' && r.c2.wait.why !== 'placed' },
  'GOAL-LAUNCH-WAIT-ON-MAIN': { title: 'A goal merged on main leaves the queue as already-on-main; one only closed on its board does not claim that',
    run: dir => { const w = world(dir, [goal('G-DONE', OLD), goal('G-CLOSED', OLD)], ['fix(sim): the work (G-DONE) (#123)'], { 'G-CLOSED': 'done' }); const g = w.tick(true); return { row: g['G-DONE'], closed: g['G-CLOSED'], launched: w.launched.length }; },
    ok: (r: { row: Row; closed: Row; launched: number }) => r.closed.status === 'done' && r.closed.wait?.code === 'closed-elsewhere' && r.row.status === 'done' && r.row.wait?.code === 'already-on-main' && r.launched === 0 },
  'GOAL-HARVEST-CLOSED-IS-NOT-MERGED': { title: 'A goal whose board row closed while it ran is not a success for whoever waits; only its commit on main is',
    run: async dir => {
      const ids = ['G-MERGED', 'G-CLOSED', 'G-UNREAD'], answers: Record<string, unknown> = {}, flows: Record<string, { green: boolean; end?: string }> = {};
      for (const id of ids) {
        const root = join(dir, id), at = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(at, { recursive: true });
        writeFileSync(join(at, 'ledger.json'), JSON.stringify({ goals: { [id]: goal(id, OLD, { status: 'placed', batch: 'b', external: true }) }, pregates: {}, batches: { b: { id: 'b', host: 'sim-a', goals: [id], at: OLD, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: { [id]: 'implement' } } } }));
        const ports = { hosts: () => ['sim-a'], readBatch: () => JSON.stringify({ envelopes: [{ id, state: 'done', summary: 'Another writer finished this.' }] }), prView: () => null, boardList: () => [], crossStatus: () => new Map([[id, 'done']]),
          mainSubjectsRead: () => id === 'G-UNREAD' ? null : id === 'G-MERGED' ? [`fix(sim): the work (${id}) (#123)`] : ['fix(sim): other work (G-OTHER) (#124)'] } as unknown as ConductorPorts;
        nodeHarvest({ dir: at, ports, policy: loadFleetConductorPolicy(), now: new Date(NOW), runId: 'sim' } as ConductorDeps);
        const worker = `conductor:${id}`;
        const ans = implementedAnswer(root, worker, await conductorOverflowFleet({ dir: at, staleMin: 5, policy: {} as never, world: 'ops', version: 'v' }).collect(worker));
        answers[id] = ans;
        const rows: FlowRow[] = []; let clock = 0;
        const flowPorts: FlowPorts = {
          implemented: async () => ans, headOf: async () => '1'.repeat(40),
          gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null, seats: async () => {},
          landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
          rows: () => rows, record: r => { rows.push(r); }, now: () => clock, sleep: async ms => { clock += ms; },
        };
        const flow = await runGoalFlow(flowPorts, true);
        flows[id] = { green: flow.green, end: flow.run.path.at(-1) };
      }
      return { answers, flows };
    },
    ok: (r: { answers: Record<string, { code: string; why: string; already?: true }>; flows: Record<string, { green: boolean; end?: string }> }) =>
      r.answers['G-MERGED']?.already === true && r.answers['G-MERGED'].code === 'already-on-main' && r.flows['G-MERGED']?.green === true && r.flows['G-MERGED']?.end === 'done'
      && ['G-CLOSED', 'G-UNREAD'].every(id => r.answers[id]?.code === 'closed-elsewhere' && !r.answers[id]!.already && r.answers[id]!.why.includes('was not seen on main')
        && r.flows[id]?.green === false && r.flows[id]?.end === 'person') },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([id, c]) => ({ id, title: c.title,
  async run(ctx) {
    const r = await c.run(join(ctx.universeRoot, id, 'loop-agents', 'fleet-conductor')); ctx.recorder.event('launch-wait', { r } as never);
    return c.ok(r as never) ? { ok: true as const } : { ok: false as const, reason: 'a goal waited without a reason, or its one step did not move it', diff: JSON.stringify(r) };
  },
}));
