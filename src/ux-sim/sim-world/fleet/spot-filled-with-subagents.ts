// SPOT-FILLED-WITH-SUBAGENTS. S: 12-23, implementation spots of 8 cores ran one or two bodies while hundreds of goals waited.
// Q: what keeps five small bodies on each without a person launching them? A: on a spot every small goal is a subagent and its own batch,
// and a spot with a free seat takes its next small goal before the repairs and large cells in front of it.
// Fake outside = the hosts' facts, the launch, the subscriptions and what a body answers. Real code = the refill the timer
// starts (harvest, autopsy, execution, place) and the shipped policy; the four live operating values are set the way the ledger sets them on 12-23.
// Observation: `placed` and `refill` events with their times. Decision: fleet-conductor.yaml yield.spot_*. Recovery: a goal without a seat waits, its reason named.
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { brainKey, type BrainSpread, type CapsulePin } from '../../../kit/fleet-conductor/account-pin.js';
import { inSubagentShare } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { missionFact } from '../supervisors/GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import type { EndedBatch } from '../../../kit/fleet-conductor/refill.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.now() - 3_600_000, GB = 1024;
const ACCOUNTS = [{ payer: 'codex', account: 'a' }, { payer: 'codex', account: 'b' }];
interface World { hosts?: string[]; free?: Record<string, number>; brainMax?: number; batch?: number; spot?: boolean;
  /** the shipped admission decides the room, from one measured host with this much free memory */ memGb?: number;
  /** hosts have a relay mission door */ relay?: boolean; hostMax?: number; goals: GoalRow[] }

const goal = (n: number, more: Partial<GoalRow> = {}): GoalRow => ({ id: `G-${n}`, title: `G-${n}`, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '',
  status: 'verified', at: new Date(AT + n).toISOString(), attempts: 0, triedHosts: [], files: [`src/ux-sim/part-${n}.ts`, `src/ux-sim/part-${n}.test.ts`],
  goal: `Synthetic code ${n} in src/ux-sim/part-${n}.ts, shown by src/ux-sim/part-${n}.test.ts`, isolationTags: ['verb:make'], ...more });

/** The first `n` goals the ledger's 0.4 share does (or does not) make a subagent on an ordinary host. */
const drawn = (n: number, small: boolean): GoalRow[] => Array.from({ length: 200 }, (_, i) => goal(i)).filter(g => inSubagentShare(g.id, 0.4) === small).slice(0, n);
/** Real room and real host choice over one synthetic measurement. */
function admission(root: string, host: string, spot: boolean, memGb: number) {
  const at = Date.now(), base = missionFact(host, at, spot), readiness = { ...base.readiness!, passed: [...base.readiness!.passed!, 'data_disk', 'root_disk', 'root_scratch', 'relay_status'] };
  const fact: HostFact = { ...base, ncpu: 8, load1: 0, memAvailGb: memGb, diskFreeMb: 120 * GB, readiness, capability: healMeasurements(readiness, null) };
  const inputs = { facts: [fact], evidence: [fact], slots: null }, quiet = { event() {} };
  const room: NonNullable<ConductorPorts['resourceRoom']> = (h, n, body, bodies, checksTypes) => fleetResourceRoom(h, n, body, Date.now(), root, inputs, quiet, bodies, checksTypes);
  const hosts: ConductorPorts['hosts'] = (_p, q) => q ? gatePlacement(Date.now(), quiet, root, inputs)({ ...q, purpose: 'ta-launch', kind: 'fleet-batch', action: q.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [host];
  return { room, ports: { hosts, resourceRoom: room } };
}

async function world(root: string, w: World) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const set = await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: root });
  if (!set.ok) throw Error(JSON.stringify(set));
  const p = loadFleetConductorPolicy(), hosts = w.hosts ?? ['spot-1'], free = { ...w.free }, answers = new Map<string, string | { died: string }>(), endedAt = new Map<string, string>(), envs: Record<string, string>[] = [], missions: string[] = [], texts: string[] = [];
  const ports = {
    hosts: () => hosts, preemptible: () => w.spot !== false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 31 * GB, freeRamMb: free[hostname] ?? 28 * GB, cpus: 8 }),
    accountPin: (_host: string, spread?: BrainSpread): CapsulePin => {
      const key = (a: { payer: string; account?: string }) => brainKey(a.payer, a.account), pick = ACCOUNTS.find(a => !spread?.full.includes(key(a)));
      return pick ? { account: pick.account, why: 'synthetic', brain: { route: `synthetic-${key(pick)}`, ...pick } } : { account: null, why: 'all full', wait: 'all full' };
    },
    launch: (_h: string, _b: string, goals: { goal: string }[], env: Record<string, string>) => { envs.push(env); texts.push(...goals.map(g => g.goal)); return { ok: true, detail: 'synthetic' }; },
    endedBatches: async (rows: readonly { id: string }[]) => rows.filter(b => endedAt.has(b.id)).map((b): EndedBatch => ({ id: b.id, at: endedAt.get(b.id)! })),
    readBatch: (_h: string, id: string) => answers.get(id) ?? null, mergedOnMain: () => false, mail: () => true,
    ...(w.relay ? { missionAvailable: () => ({ door: 'relay', why: 'synthetic' }), prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }), launchMission: (_h: string, id: string) => { missions.push(id); return { ok: true, id }; }, readMission: (_h: string, id: string) => ({ status: 'running', id }) } : {}),
    ...(w.memGb ? admission(root, hosts[0]!, w.spot !== false, w.memGb).ports : {}),
  } as unknown as ConductorPorts;
  const deps = (): ConductorDeps => ({ dir, runId: 'filled', now: new Date(), ports,
    policy: { ...p, placement: { ...p.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...p.yield, subagentShare: 0.4, subagentCodeMax: 20, subagentHostMax: w.hostMax ?? 5, subagentBrainMax: w.brainMax ?? 7, ...(w.batch ? { spotBatchMax: w.batch, subagentBatchMax: w.batch } : {}) } } });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(w.goals.map(g => [g.id, g])), batches: {}, pregates: {} } satisfies Ledger));
  const running = () => Object.values(readLedger({ dir }).batches).filter(b => b.executionPath === 'subagent' && b.state === 'placed' && !b.finishedAt);
  return {
    dir, free, envs, missions, texts, running, goals: () => readLedger({ dir }).goals,
    /** one look of the refill, by its real entry */
    look: async () => { await runConductorNode('refill', deps()); return running(); },
    /** the body of one goal ends; nothing at HQ knows it before the next look */
    end: (id: string, state: 'done' | 'failed', summary: string) => {
      const b = running().find(x => x.goals.includes(id)); assert(b, `${id} does not run`);
      endedAt.set(b.id, new Date().toISOString());
      answers.set(b.id, JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: b.goals.map(g => ({ id: g, state, summary })) }));
      return b.id;
    },
    /** the body's process is gone and left no answer */
    die: (id: string) => { const b = running().find(x => x.goals.includes(id))!; endedAt.set(b.id, new Date().toISOString()); answers.set(b.id, { died: 'no batch process and no output' }); return b.id; },
    events: (kind: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>).filter(e => e.kind === kind),
    waiting: () => Object.values(readLedger({ dir }).goals).filter(g => g.status === 'verified'),
    placedAt: () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { ts: string; kind: string; goals: string[]; host: string }).filter(e => e.kind === 'placed'),
  };
}
const ids = (bs: { goals: string[] }[]) => bs.flatMap(b => b.goals).sort();
const many = (n: number, more?: Partial<GoalRow>) => Array.from({ length: n }, (_, i) => goal(i, more));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-FILLED-WITH-SUBAGENTS',
  title: 'an 8-core spot runs five subagents while work waits, and a free seat gets its next goal at once',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);

    // C1, U1 · twelve goals on one spot: five run together, one goal a batch, though the draw gives subagents only 0.4 of the work
    const a = await world(root('twelve'), { goals: many(12) });
    let run = await a.look();
    assert.equal(ids(run).length, 5, `five seats, ${ids(run).length} filled`);
    assert(run.every(b => b.goals.length === 1), 'a seat of the spot waits for the other goals of its batch');
    // E1 · one of them ends first: the next look fills its seat, the other four go on
    const first = run[0]!.goals[0]!, others = ids(run).filter(id => id !== first);
    a.end(first, 'failed', 'tests failed');
    run = await a.look();
    assert.equal(run.length, 5, 'the seat stayed empty');
    assert(others.every(id => ids(run).includes(id)), 'a running goal was stopped');
    // U1 · to the end of the queue: each seat is filled within two minutes of its goal's end, by the refill's own record of both times
    for (let i = 0; i < 20 && a.waiting().length; i++) {
      a.end(a.running()[0]!.goals[0]!, 'failed', 'tests failed');
      await a.look();
    }
    const filled = a.events('refill').flatMap(e => (e.seats as { ended: string; placed: string | null; sec: number | null }[] | undefined) ?? []);
    const gaps = filled.map(x => x.sec);
    assert(filled.length >= 7 && filled.every(x => x.placed !== null && x.sec !== null && x.sec <= 120), JSON.stringify(filled));
    // E3 · the type check of such a body belongs to the check server: the body is told so, and its own hand-over skips only that check
    assert(a.envs.length && a.envs.every(e => e.ELANOUS_CAPSULE_TYPECHECK === 'pregate'), JSON.stringify(a.envs[0]));

    // a queue led by repairs and large cells, which take a child harness, leaves no seat empty: the small goals behind them go first
    const large = Array.from({ length: 12 }, (_, i) => { const at = new Date(AT - 60_000 + i).toISOString(); return i % 2 ? goal(80 + i, { at, difficulty: 'hard' }) : goal(80 + i, { at, id: `LAND-REPAIR-${80 + i}`, kind: 'land-repair' }); });
    const lead = await world(root('led'), { goals: [...large, ...many(6)] });
    await lead.look();
    assert.equal(lead.running().length, 5, `the head of the queue kept seats empty: ${ids(lead.running())}`);

    // the shipped room, with memory for small bodies only: small goals that other hosts would run as child harnesses still take the spot's seats
    const tight = 20, room = admission(root('room-only'), 'spot-1', true, tight).room;
    assert(room('spot-1', 0, 'child-harness', []).left === 0 && room('spot-1', 0, 'subagent', []).left > 0, `the synthetic host does not show the case: ${JSON.stringify([room('spot-1', 0, 'child-harness', []), room('spot-1', 0, 'subagent', [])])}`);
    const q = await world(root('room'), { memGb: tight, goals: drawn(6, false) });
    await q.look();
    assert.equal(q.running().length, room('spot-1', 0, 'subagent', []).left, 'a spot with room for small bodies stayed empty behind goals the share calls large');

    // … and an 8-core spot with 28 GiB free has five of them: no room is kept there for a type check these bodies do not run
    const five = await world(root('five'), { memGb: 28, goals: many(12) });
    await five.look();
    assert.equal(five.running().length, 5, `the shipped room lets ${five.running().length} small bodies on an 8-core spot`);

    // a relay mission weighs what a subagent does but may check types on the spot: that room is kept from it, and only from it
    const mission = await world(root('mission'), { memGb: tight, relay: true, hostMax: 2, goals: [...many(6), ...Array.from({ length: 3 }, (_, i) => goal(20 + i, { difficulty: 'hard' }))] });
    await mission.look();
    assert.equal(mission.running().length, 2, 'the small goals did not take their two seats');
    assert.deepEqual(mission.missions, [], 'a mission took the memory its own type check needs');
    const roomy = await world(root('mission-room'), { memGb: 28, relay: true, goals: many(3, { difficulty: 'hard' }) });
    await roomy.look();
    assert(roomy.missions.length > 0, `no relay mission started on a spot with room for one: ${JSON.stringify(roomy.events('place-tick').at(-1))}`);

    // E2 · no memory on the first spot: the goal goes to the second, what runs on the first goes on
    const m = await world(root('memory'), { hosts: ['spot-1', 'spot-2'], goals: many(12) });
    m.free['spot-2'] = 1 * GB;
    await m.look();
    assert(m.running().length > 1 && m.running().every(b => b.host === 'spot-1'), 'nothing ran on the first spot');
    m.free['spot-1'] = 1 * GB; m.free['spot-2'] = 28 * GB;
    const gone = m.running()[0]!.goals[0]!, stay = ids(m.running()).filter(id => id !== gone);
    m.end(gone, 'failed', 'tests failed');
    await m.look();
    assert.deepEqual(ids(m.running().filter(b => b.host === 'spot-1')), stay, 'the full spot took a goal or lost one');
    assert.equal(m.running().filter(b => b.host === 'spot-2').length, 5);

    // E4 · one subscription is full: the next goals think with the other
    const t = await world(root('brains'), { goals: many(8), brainMax: 3 });
    await t.look();
    const brains = t.running().map(b => b.brain!.account);
    assert.equal(brains.length, 5); assert.equal(brains.filter(x => x === 'a').length, 3); assert.equal(brains.filter(x => x === 'b').length, 2);

    // E5 · one body dies: its goal alone is placed again, by the ledger, and the other four go on in the batches they had
    const x = await world(root('dies'), { goals: many(5) });
    await x.look();
    const dead = x.running()[2]!.goals[0]!, had = new Map(x.running().map(b => [b.goals[0]!, b.id]));
    const old = x.die(dead);
    for (let i = 0; i < 3 && (x.goals()[dead]!.status !== 'placed' || x.goals()[dead]!.batch === old); i++) await x.look();
    const again = x.goals()[dead]!;
    assert(again.status === 'placed' && again.batch !== old, `the dead goal was not placed again: ${JSON.stringify({ status: again.status, why: again.why, cls: again.cls, holds: readLedger({ dir: x.dir }).hostHolds })}`);
    for (const [id, batch] of had) if (id !== dead) assert(x.goals()[id]!.status === 'placed' && x.goals()[id]!.batch === batch, `${id} was touched`);

    // a second dead body with nothing delivered between them is the host's fault: no more goals go there for a while
    x.die(x.running()[0]!.goals[0]!);
    const held = await x.look();
    assert(held.length === 4 && readLedger({ dir: x.dir }).hostHolds?.['spot-1'], 'a host whose bodies die goes on taking goals');

    // a fixed host keeps its cooldown after the first dead body
    const fixed = await world(root('fixed'), { spot: false, batch: 1, goals: drawn(3, true) });
    await fixed.look();
    assert.equal(fixed.running().length, 3, 'three small goals did not start on the fixed host');
    fixed.die(fixed.running()[0]!.goals[0]!);
    await fixed.look();
    assert(readLedger({ dir: fixed.dir }).hostHolds?.['spot-1'], 'a fixed host lost its cooldown');

    // … and bodies that only read or judge, of a lower level, have a seat each too
    const l = await world(root('readers'), { goals: many(4, { isolationTags: ['verb:verify'] }) });
    const readers = await l.look();
    assert(readers.length > 1 && readers.every(b => b.goals.length === 1), `readers share a batch: ${JSON.stringify(readers.map(b => b.goals))}`);

    // E6 · the two goals in front touch one file: one of them runs, and goals that touch other files take the seats
    const same = ['src/ux-sim/shared.ts', 'src/ux-sim/shared.test.ts'];
    const s = await world(root('same-file'), { goals: [goal(0, { files: same }), goal(1, { files: same }), ...many(8).slice(2)] });
    await s.look();
    assert.equal(s.running().length, 5);
    assert.equal(ids(s.running()).filter(id => id === 'G-0' || id === 'G-1').length, 1, 'two goals on one file run together');
    // … nor when the ledger allows several goals in one batch, whose bodies run side by side
    const wide = await world(root('same-batch'), { batch: 3, goals: [goal(0, { files: same }), goal(1, { files: same }), ...many(8).slice(2)] });
    await wide.look();
    assert(wide.running().some(b => b.goals.length > 1), 'no batch of several goals');
    assert.equal(ids(wide.running()).filter(id => id === 'G-0' || id === 'G-1').length, 1, 'two goals on one file share a batch');
    // a large goal in between, which cannot join that batch, takes no file from the small goal behind it
    const between = await world(root('between'), { batch: 3, goals: [goal(0), goal(1, { files: same, difficulty: 'hard' }), goal(2, { files: same })] });
    await between.look();
    assert(between.running().some(b => ids([b]).join() === 'G-0,G-2'), `the small goal lost its place to one that cannot join: ${JSON.stringify(between.running().map(b => b.goals))}`);
    // … nor on another host, in a batch of child harnesses: the next goal takes the place
    const other = await world(root('other-host'), { spot: false, goals: [goal(0, { files: same, difficulty: 'hard' }), goal(1, { files: same, difficulty: 'hard' }), ...many(8, { difficulty: 'hard' }).slice(2)] });
    await other.look();
    const heavy = Object.values(readLedger({ dir: other.dir }).batches);
    assert(heavy.some(b => b.goals.length > 1), `no batch of several child harnesses: ${JSON.stringify(heavy.map(b => [b.executionPath, b.goals]))}`);
    assert.equal(ids(heavy).filter(id => id === 'G-0' || id === 'G-1').length, 1, 'two goals on one file share a batch of child harnesses');
    ctx.recorder.event('spot-filled', { gaps, placed: a.placedAt().map(e => ({ at: e.ts, goal: e.goals[0], host: e.host })) });
    return { ok: true };
  },
}];
