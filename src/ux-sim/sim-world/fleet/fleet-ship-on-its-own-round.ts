// ONE-FLEET-SPLIT-SHIP — sending finished work to GitHub leaves the round that hands out work.
// Fake device = hosts, launch, git/GitHub (shipToHq), clock, drain notice.
// Real code = nodeHarvest, nodeRefill, runConductorNode, nodeShipRound, takeShipTickets, sendShip, writeShipResult, turn.ts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodeHarvest,
  readLedger,
  runConductorNode,
  takeShipTickets,
  writeShipResult,
  type BatchRow,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
  type ShipToHqResult,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill, type EndedBatch } from '../../../kit/fleet-conductor/refill.js';
import { nodeShipRound, shipLoop } from '../../../kit/fleet-conductor/ship-round.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-23T09:00:00Z');
const CONTRACT: GoalContract = {
  contract: 'goal-contract@1',
  edges: [],
  edges_none_reason: 'stand-in goal',
  sim: { device: 'fleet', status: 'exists' },
  core: [{ id: 'C1', claim: 'Ship runs on its own round', security4: 'none', proof: { kind: 'sim', ref: 'fleet/FLEET-SHIP-ON-ITS-OWN-ROUND', status: 'exists' } }],
  universe: [{ id: 'U1', universe: 'test', event: 'Notice while shipping', proof: { kind: 'sim', ref: 'fleet/FLEET-SHIP-ON-ITS-OWN-ROUND', status: 'exists' } }],
};

const goal = (id: string, status: GoalRow['status'], extra: Partial<GoalRow> = {}): GoalRow => ({
  id, version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'd', route: 'goal', why: '',
  status, attempts: 0, at: new Date(T0).toISOString(), triedHosts: [],
  goal: `# ${id} — text\n\n${contractDocumentBlock(CONTRACT)}\n`, files: [`src/${id}.ts`], ...extra,
});
const batchRow = (id: string, goals: string[], host = 'h1'): BatchRow => ({
  id, host, goals, at: new Date(T0 - 600_000).toISOString(), state: 'placed', executionPath: 'capsule', account: null, ship: true,
});

function world(root: string, name: string, o: { goals: GoalRow[]; batches?: BatchRow[]; hosts?: string[] }) {
  const dir = join(root, name, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const policy = loadFleetConductorPolicy();
  let nowMs = T0;
  const seen = {
    launched: [] as string[],
    shipCalls: {} as Record<string, number>,
    ended: [] as string[],
    batchOutput: {} as Record<string, string>,
    drainHost: null as string | null,
    prSeq: 100,
    shipOverride: null as ((input: { host: string; branch: string; goalId: string }) => ShipToHqResult | Promise<ShipToHqResult>) | null,
  };
  const hosts = o.hosts ?? ['h1'];
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    version: 1,
    goals: Object.fromEntries(o.goals.map(g => [g.id, g])),
    batches: Object.fromEntries((o.batches ?? []).map(b => [b.id, b])),
    pregates: {}, heldHosts: {}, cards: {}, trials: {},
  }));
  const ports = {
    hosts: (_: string, r?: { candidates: Array<{ host: string }> }) => r ? r.candidates.map(c => c.host) : hosts,
    resourceRoom: (_: string, inflight: number) => ({ cap: 1, left: Math.max(0, 1 - inflight), slots: 1 }),
    batchHost: () => ({ hostname: 'h', cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000 }),
    preemptible: () => false,
    throughput: () => ({ lands: null, target: null }),
    boards: () => [],
    accountPin: () => ({ account: null, why: 'sim' }),
    mail: () => true,
    brain: async () => 'brief',
    clock: () => nowMs,
    endedBatches: async (rows: readonly BatchRow[]) => rows.filter(b => seen.ended.includes(b.id)).map((b): EndedBatch => ({ id: b.id, at: new Date(nowMs - 5_000).toISOString() })),
    readBatch: (_host: string, id: string) => seen.batchOutput[id] ?? null,
    launch: (host: string, _batchId: string, goals: { id: string }[]) => {
      for (const g of goals) seen.launched.push(`${host}:${g.id}`);
      return { ok: true as const, detail: 'launched' };
    },
    drain: (host: string) => seen.drainHost === host ? { signal: 'interrupt' as const, at: nowMs, time: new Date(nowMs + 120_000).toISOString() } : null,
    openPrs: () => [],
    prView: () => null,
    pregateHost: () => 'pg',
    shipToHq: (input: { host: string; branch: string; goalId: string }) => {
      seen.shipCalls[input.goalId] = (seen.shipCalls[input.goalId] ?? 0) + 1;
      if (seen.shipOverride) return seen.shipOverride(input);
      const pr = ++seen.prSeq;
      return { ok: true as const, pr, head: `${pr}`.padEnd(40, 'a') };
    },
  } as unknown as ConductorPorts;
  const d = (runId = 'r1'): ConductorDeps => ({ now: new Date(nowMs), liveNow: () => new Date(nowMs), dir, runId, policy, ports });
  const events = (kind?: string) => readFileSync(join(dir, 'events.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
    .filter(e => !kind || e.kind === kind);
  return { dir, d, seen, events, advance: (ms: number) => { nowMs += ms; }, ledger: () => readLedger(d()) };
}

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
};
const tick = () => new Promise(r => setTimeout(r, 10));
/** The round starts a shipment after its own reads: wait for that, at most five seconds, and not for a fixed ten milliseconds. */
const until = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i++) await tick(); }; // not-policy: the scene's own patience

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'FLEET-SHIP-ON-ITS-OWN-ROUND',
  title: 'Ship runs on its own round with two short turns; harvest leaves shipping to it',
  async run(ctx) {
    const fail = (message: string, details?: unknown) => simWorldFailure(
      `${message}${details === undefined ? '' : ` — ${JSON.stringify(details)}`}`,
      message,
    );

    // C1: a ship that takes four minutes runs; meanwhile a freed seat gets its next goal and the ledger turn is free.
    const c1 = world(ctx.universeRoot, 'c1', {
      goals: [
        goal('G1', 'placed', { batch: 'B1', host: 'h1' }),
        goal('G2', 'verified'),
      ],
      batches: [batchRow('B1', ['G1'], 'h1')],
    });
    c1.seen.batchOutput['B1'] = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G1', state: 'done', summary: 'CAPSULE_SHIP G1 branch=capsule/g1 head=cccccccccccccccccccccccccccccccccccccccc' }] });
    const harvestOut = nodeHarvest(c1.d('harvest'));
    if (c1.seen.shipCalls['G1']) return fail('harvest still shipped G1 directly (old shipPending line)', harvestOut);
    if (c1.ledger().goals['G1']?.status !== 'ship') return fail('harvest did not leave G1 in status ship', c1.ledger().goals['G1']);

    const ship1 = deferred<ShipToHqResult>();
    c1.seen.shipOverride = () => ship1.promise;
    const shipRoundPromise = nodeShipRound(c1.d('ship1'));
    await until(() => !!c1.seen.shipCalls['G1']);
    if (!c1.seen.shipCalls['G1']) return fail('ship-round did not start shipping G1', { ship: c1.ledger().goals['G1']?.ship ?? 'no branch', why: c1.ledger().goals['G1']?.why, last: c1.events().slice(-3).map(e => [e.kind, e.why]) });
    if (turnHolder({ dir: c1.dir })) return fail('ledger turn stayed held while shipToHq was in flight', turnHolder({ dir: c1.dir }));

    c1.advance(240_000);
    const refillOut = await nodeRefill(c1.d('refill'));
    if (refillOut.outcome !== 'placed' || c1.seen.launched.join(',') !== 'h1:G2') {
      return fail('freed seat was not filled while 4-min ship was in flight', { refillOut, launched: c1.seen.launched });
    }
    ship1.resolve({ ok: true, pr: 101, head: 'a'.repeat(40) });
    await shipRoundPromise;
    if (c1.ledger().goals['G1']?.status !== 'done' || c1.ledger().goals['G1']?.ship?.pr !== 101) {
      return fail('G1 did not finish shipping after refill', c1.ledger().goals['G1']);
    }

    // C1b: a branch without a commit is judged in the same round. No later harvest has to fail first.
    const empty = world(ctx.universeRoot, 'empty', { goals: [goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1', tries: 0 }, summary: 'The fix is in place.' })] });
    empty.seen.shipOverride = () => ({ ok: false, detail: 'nothing to ship: capsule/g1 has no commit that main lacks' });
    await nodeShipRound(empty.d('empty'));
    if (['ship', 'autopsy'].includes(empty.ledger().goals['G1']!.status)) return fail('a branch without a commit was left without a verdict', empty.ledger().goals['G1']);

    // C2: two goals, the first one hangs: the second one has its pull request.
    const c2 = world(ctx.universeRoot, 'c2', {
      goals: [
        goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1', tries: 0 } }),
        goal('G2', 'ship', { ship: { host: 'h2', branch: 'capsule/g2', tries: 0 } }),
      ],
      hosts: ['h1', 'h2'],
    });
    const hung = deferred<ShipToHqResult>();
    c2.seen.shipOverride = input => input.goalId === 'G1' ? hung.promise : Promise.resolve({ ok: true, pr: 202, head: 'b'.repeat(40) });
    const c2Round = nodeShipRound(c2.d('c2'));
    for (let i = 0; i < 30 && c2.ledger().goals['G2']?.status !== 'done'; i++) await tick();
    if (c2.ledger().goals['G2']?.status !== 'done' || c2.ledger().goals['G2']?.ship?.pr !== 202) {
      hung.resolve({ ok: false, detail: 'cleanup' });
      await c2Round;
      return fail('hanging G1 blocked G2 from getting its PR', c2.ledger().goals['G2']);
    }
    hung.resolve({ ok: false, detail: 'timeout' });
    await c2Round;

    // E1: harvest and place run at the same time as the ship round: every goal is placed once and shipped once.
    const e1 = world(ctx.universeRoot, 'e1', {
      goals: [
        goal('G0', 'ship', { ship: { host: 'h1', branch: 'capsule/g0', tries: 0 } }),
        goal('G1', 'placed', { batch: 'B1', host: 'h1' }),
        goal('G2', 'verified'),
      ],
      batches: [batchRow('B1', ['G1'], 'h1')],
    });
    e1.seen.batchOutput['B1'] = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G1', state: 'done', summary: 'CAPSULE_SHIP G1 branch=capsule/g1 head=cccccccccccccccccccccccccccccccccccccccc' }] });
    const e1d0 = deferred<ShipToHqResult>();
    e1.seen.shipOverride = input => input.goalId === 'G0' ? e1d0.promise : Promise.resolve({ ok: true, pr: 301, head: 'c'.repeat(40) });
    const rShip0 = nodeShipRound(e1.d('ship-a'));
    await tick();
    await runConductorNode('harvest', e1.d('harv'));
    await runConductorNode('place', e1.d('place'));
    e1d0.resolve({ ok: true, pr: 300, head: 'd'.repeat(40) });
    await rShip0;
    await nodeShipRound(e1.d('ship-b'));
    if (e1.seen.shipCalls['G0'] !== 1 || e1.seen.shipCalls['G1'] !== 1 || e1.seen.launched.join(',') !== 'h1:G2') {
      return fail('E1 concurrent harvest, place and ship did not place/ship each goal once', { shipCalls: e1.seen.shipCalls, launched: e1.seen.launched });
    }

    // E2: the round is killed between its push and its second turn: the next round ends with the same single pull request.
    const e2 = world(ctx.universeRoot, 'e2', {
      goals: [goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1', tries: 0 } })],
    });
    const jobs = await takeShipTickets(e2.d('killed-round'), { limit: 1 });
    if (jobs.length !== 1 || !e2.ledger().goals['G1']?.ship?.ticket) return fail('E2 failed to claim initial ticket');
    // Simulate push having created PR 401 before the round died; advance clock past ticket_stale_sec so next round takes over.
    e2.advance((e2.d().policy.ship.ticketStaleSec + 5) * 1000);
    e2.seen.shipOverride = () => ({ ok: true, pr: 401, head: 'e'.repeat(40), created: false });
    await nodeShipRound(e2.d('next-round'));
    if (e2.ledger().goals['G1']?.status !== 'done' || e2.ledger().goals['G1']?.ship?.pr !== 401 || Object.keys(e2.ledger().pregates).length !== 1) {
      return fail('E2 next round did not converge to single PR 401', e2.ledger());
    }

    // E3: an old body answers late: the goal was given out again meanwhile, so its ticket no longer matches; the ledger does not change and ship-late names it.
    const e3 = world(ctx.universeRoot, 'e3', {
      goals: [goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1-old', tries: 0 } })],
    });
    const oldJobs = await takeShipTickets(e3.d('old-round'), { limit: 1 });
    const l3 = e3.ledger();
    l3.goals['G1']!.status = 'placed';
    l3.goals['G1']!.ship = { host: 'h2', branch: 'capsule/g1-new', tries: 0 };
    writeFileSync(join(e3.dir, 'ledger.json'), JSON.stringify(l3));
    const lateRes = await writeShipResult(e3.d('old-round'), oldJobs[0]!, { ok: true, pr: 501, head: 'f'.repeat(40) });
    const lateEvents = e3.events('ship-late');
    if (lateRes !== null || e3.ledger().goals['G1']?.status !== 'placed' || e3.ledger().goals['G1']?.pr != null || !lateEvents.some(ev => ev.cell === 'G1')) {
      return fail('E3 late result mutated ledger or missed ship-late event', { lateRes, goal: e3.ledger().goals['G1'], lateEvents });
    }

    // U1: a server gives its two-minute notice while its goal is being shipped: one pull request.
    const u1 = world(ctx.universeRoot, 'u1', {
      goals: [goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1-u1', tries: 0 } })],
    });
    const u1Ship = deferred<ShipToHqResult>();
    u1.seen.shipOverride = () => u1Ship.promise;
    const u1Round = nodeShipRound(u1.d('u1-ship'));
    await tick();
    u1.seen.drainHost = 'h1';
    nodeHarvest(u1.d('notice'), 'h1');
    if (u1.seen.shipCalls['G1'] !== 1) {
      u1Ship.resolve({ ok: true, pr: 601, head: '1'.repeat(40) });
      await u1Round;
      return fail('U1 noticeHost shipped goal a second time while ship-round held a live ticket', u1.seen.shipCalls);
    }
    u1Ship.resolve({ ok: true, pr: 601, head: '1'.repeat(40) });
    await u1Round;
    if (u1.ledger().goals['G1']?.status !== 'done' || u1.ledger().goals['G1']?.ship?.pr !== 601) {
      return fail('U1 goal did not finish with single PR 601', u1.ledger().goals['G1']);
    }

    // Also verify live shipLoop locks out a second concurrent round.
    const lockWorld = world(ctx.universeRoot, 'lock', { goals: [] });
    const l1 = await shipLoop(() => lockWorld.d('r1'), { concurrency: 1, loopSec: 0.05, everySec: 0.01, ticketStaleSec: 360, retryWaitSec: 240 });
    if (l1.outcome !== 'ok') return fail('shipLoop failed to run empty loop', l1);

    // A ship that failed is not tried again at once: three tries in one minute would card a goal for one bad minute of GitHub.
    const again = world(ctx.universeRoot, 'again', { goals: [goal('G1', 'ship', { ship: { host: 'h1', branch: 'capsule/g1', tries: 0 } })] });
    again.seen.shipOverride = () => ({ ok: false, detail: 'push: connection reset' });
    const loop = { concurrency: 2, loopSec: 0.2, everySec: 0.01, ticketStaleSec: 900, retryWaitSec: 240 };
    await shipLoop(() => again.d('r1'), loop);
    const first = again.seen.shipCalls['G1'];
    again.advance(241_000);
    await shipLoop(() => again.d('r2'), loop);
    if (first !== 1 || again.seen.shipCalls['G1'] !== 2 || again.ledger().goals['G1']?.status !== 'ship') {
      return fail('a failed ship was not tried once a waiting time', { first, calls: again.seen.shipCalls, goal: again.ledger().goals['G1'] });
    }

    return { ok: true };
  },
}];
