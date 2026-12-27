import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePredicate, type ConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import { budgetUsd, loadSpotPolicy, runSpotNode, paceUsd, LIVE_SPOT, type SpotFacts, type DecisionCard, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { loadKpiCapacityPolicy, runKpiCapacityNode, type CardInput, type KpiCapacityDeps } from '../../../res-graphs/kpi-capacity.js';
import { recordTestStageSignal } from '../../../kit/gate-desk/live.js';
import type { DeskStore, DispatchReport } from '../../../kit/gate-desk/index.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { STAGES, implSignalOf, landSignalOf, landSlotsFrom, releaseSignalOf, reviewSignalOf, stageSignals, stageSlotsTick, testSignalOf, type Stage, type StageSlotsSnapshot } from '../../../kit/stage-slots/index.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { parseSignalFile, stageRunsPath, readStageSignals, recordAllocatorSignals, recordStageSignal, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { policy, StageSlotsWorld } from './stage-slots.js';

export const caps = (snapshot: StageSlotsSnapshot): Record<Stage, number> => Object.fromEntries(
  STAGES.map(stage => [stage, 'cap' in snapshot.stages[stage] ? snapshot.stages[stage].cap : 0]),
) as Record<Stage, number>;

export function tick(world: StageSlotsWorld, rows: readonly unknown[], prev: StageSlotsSnapshot | null): StageSlotsSnapshot {
  return stageSlotsTick({ now: world.now, policy, signalRows: rows, prev, hosts: world.hosts,
    // Resource-aware pregate now needs 16 cores to supply four slots; land keeps its original 10-core fixture.
    testHosts: world.hosts.map(h => ({ ...h, ncpu: 16 })),
    implHosts: world.hosts, fleetRoom: world.hosts.length, ghShareLeft: 0.8, review: { unblocked: ['terra', 'claude-acp'] } }).snapshot;
}

export function row(stage: string, at: number, cap: number, waiting: number): Record<string, unknown> {
  const date = new Date(at);
  const common = { waiting, cap, done: 0, waitMinutes: [40] };
  if (stage === 'land') return { ...landSignalOf({ landed: [], decisions: Array.from({ length: waiting }, () => ({ action: 'wait', why: `slots ${cap} full` })) }, [], cap, date, date), waitMinutes: [40] };
  if (stage === 'review') return reviewSignalOf({ ...common, inflight: cap, overload: 0 }, date);
  if (stage === 'test') return testSignalOf(common, date);
  if (stage === 'impl') return implSignalOf(common, date);
  if (stage === 'release') return releaseSignalOf(common, date);
  return { at: date.toISOString(), stage, ...common, refused: {} };
}

export function appendSignal(path: string, signal: Record<string, unknown>): void {
  if (!recordStageSignal(signal, { path, keepRows: policy.signalsKeepRows })) throw new Error(`failed to record ${path}`);
}

async function perStage(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const results = STAGES.map(stage => {
    const world = new StageSlotsWorld();
    const before = tick(world, [], null);
    const old = caps(before);
    const ledgerKey = join(ctx.universeRoot, 'stage-elastic', `${stage}.jsonl`);
    appendSignal(ledgerKey, row(stage, world.now, old[stage], 40));
    const first = tick(world, readStageSignals(ledgerKey), before);
    const duration = policy.stages[stage]?.sustainMin ?? 0;
    const firstCaps = caps(first);
    if (duration > 1) {
      world.step(duration - 1);
      appendSignal(ledgerKey, row(stage, world.now, old[stage], 40));
    }
    const preEligible = duration === 0 ? before : duration > 1 ? tick(world, readStageSignals(ledgerKey), first) : first;
    const preCaps = caps(preEligible);
    world.step(duration > 1 ? 1 : duration);
    appendSignal(ledgerKey, row(stage, world.now, old[stage], 40));
    const after = duration === 0 ? first : tick(world, readStageSignals(ledgerKey), preEligible);
    const next = caps(after);
    const root = mkdtempSync(join(ctx.universeRoot, 'resize-'));
    const runId = `sim-grow-${stage}`;
    if (!publishStageSlots(preEligible, 'live', [], 'sim-hold', root)
      || !publishStageSlots(after, 'live', [], runId, root)) throw new Error('Snapshot write failed');
    const changes = parseSignalFile(stageRunsPath(root));
    const change = changes[0] as Record<string, unknown> | undefined;
    return { stage, changes, queueDepth: 40, waitP50: after.stages[stage].waitP50Min, signalAgeMin: 0,
      ledgerKey, before: old, first: firstCaps, preEligible: preCaps, after: next,
      why: 'why' in after.stages[stage] ? after.stages[stage].why : 'unwired',
      // first eligible tick = the tick where the wait has held for the stage's sustain_min: before it the cap holds (no premature
      // growth), at it the cap grows, and no other stage moves at any tick.
      ok: firstCaps[stage] === (duration === 0 ? next[stage] : old[stage]) && preCaps[stage] === old[stage] && next[stage] > old[stage]
        && changes.length === 1 && change?.stage === stage && change.runId === runId
        && change.at === after.at && change.previousTickAt === preEligible.at
        && change.queueDepth === 40 && change.signalAgeMin === 0
        && change.slotsBefore === old[stage] && change.slotsAfter === next[stage]
        && STAGES.every(other => other === stage || (firstCaps[other] === old[other] && preCaps[other] === old[other] && next[other] === old[other])) };
  });
  ctx.recorder.event('stage-elastic.per-stage', { results });
  return results.every(result => result.ok) ? { ok: true } : { ok: false, reason: 'one-tick-expansion', diff: JSON.stringify(results) };
}

/** The real gate signal: one gate-desk pass (recordTestStageSignal — the pregate-light queue → the `test` stage row). */
function gateDeskSignal(root: string, nowMs: number, waiting: number, cap: number, ended: ReadonlyArray<{ ok: boolean; why?: string }> = []): void {
  const iso = (ms: number) => new Date(ms).toISOString();
  const jobs = [
    ...Array.from({ length: waiting }, (_, i) => ({ key: `pregate-light-q${nowMs}-${i}`, kind: 'pregate-light', status: 'queued', queuedAt: iso(nowMs - 40 * 60_000) })),
    ...ended.map((e, i) => ({ key: `pregate-light-e${nowMs}-${i}`, kind: 'pregate-light', status: e.ok ? 'done' : 'failed', endedAt: iso(nowMs - 30_000),
      result: e.ok ? { rc: 0 } : { rc: 1, why: e.why ?? '' } })),
  ];
  const store = { root, list: () => jobs } as unknown as DeskStore;
  const report = { at: iso(nowMs), reaped: [], launched: [], queued: { 'pregate-light': { count: waiting, oldestMin: 40 } }, running: 0, room: { pregate: cap }, removed: 0 } as unknown as DispatchReport;
  if (!recordTestStageSignal(store, report, root, nowMs, null)) throw new Error('gate-desk signal not recorded');
}

/** The gate stage = the one wired stage whose remote lane routes `pregate` (read from the shipped policy — never a name). */
function gateStageOf(): Stage {
  const lanes = STAGES.filter(st => { const p = policy.stages[st] as { remoteLane?: { routePurpose?: string } } | null; return p?.remoteLane?.routePurpose === 'pregate'; });
  if (lanes.length !== 1) throw new Error(`expected exactly one pregate (gate) stage in stage-slots.yaml, found ${JSON.stringify(lanes)}`);
  return lanes[0]!;
}

async function shift(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // E1 core (Terra #44322): the gate is the stage the policy routes to the pregate lane (resolved, not named) and its rows come
  // from the real gate producer (gate-desk recordTestStageSignal). Scope = gate ⊕ land only: every other stage is checked flat
  // on every tick (review · release · impl · author belong to other cells).
  //   t1 gate queue 40 held for sustain_min → gate grows alone;
  //   t2..tn (inside the gate's cooldown) gate queue 40 keeps arriving every minute → gate holds on every one of those ticks;
  //   the shift tick (cooldown over): gate queue clears with host-overload refusals AND land has waited sustain_min → in that one
  //          tick the gate steps down and land alone grows — no tick grows two stages.
  const gate = gateStageOf();
  const world = new StageSlotsWorld();
  const root = mkdtempSync(join(ctx.universeRoot, 'shift-'));
  const sig = () => readStageSignals(stageSignalsPath(root));
  const before = tick(world, [], null);
  const old = caps(before);
  const gateP = policy.stages[gate]!; const landP = policy.stages.land!;
  const ticks: Array<{ at: number; caps: Record<Stage, number>; grew: Stage[]; gateWhy: string | null }> = [];
  const grew = (a: Record<Stage, number>, b: Record<Stage, number>) => STAGES.filter(st => b[st] > a[st]);
  const push = (snap: StageSlotsSnapshot, prevCaps: Record<Stage, number>) => {
    const c = caps(snap);
    ticks.push({ at: world.now, caps: c, grew: grew(prevCaps, c), gateWhy: 'why' in snap.stages[gate] ? snap.stages[gate].why : null });
    return c;
  };
  gateDeskSignal(root, world.now - gateP.sustainMin * 60_000, 40, old[gate]);
  gateDeskSignal(root, world.now, 40, old[gate]);
  let snap = tick(world, sig(), before);
  const c1 = push(snap, old);
  const grownAt = world.now;
  // consecutive injections inside the gate's cooldown: one tick per minute; the land queue starts building sustain_min before the
  // gate's cooldown ends, so the bottleneck moves on exactly one tick (the shift tick)
  const shiftAt = grownAt + gateP.cooldownMin * 60_000;
  const landFrom = shiftAt - landP.sustainMin * 60_000;
  let prev = c1;
  for (let m = 1; m < gateP.cooldownMin; m++) {
    world.step(1);
    gateDeskSignal(root, world.now, 40, prev[gate]);
    if (world.now >= landFrom) appendSignal(stageSignalsPath(root), row('land', world.now, prev.land, 40));
    snap = tick(world, sig(), snap);
    prev = push(snap, prev);
  }
  const duringCooldown = ticks.slice(1);
  // the shift tick: the gate queue clears with host-overload refusals while land has waited sustain_min
  world.now = shiftAt;
  gateDeskSignal(root, world.now, 0, prev[gate], [{ ok: true }, { ok: true }, ...Array.from({ length: 4 }, () => ({ ok: false, why: 'host busy: overload' }))]);
  appendSignal(stageSignalsPath(root), row('land', world.now, prev.land, 40));
  snap = tick(world, sig(), snap);
  const last = push(snap, prev);
  const outside = STAGES.filter(st => st !== gate && st !== 'land');
  const result = { gate, scope: [gate, 'land'], ledgerKey: stageSignalsPath(root), before: old, ticks,
    landGrewDuringCooldown: duringCooldown.filter(t => t.grew.includes('land')).length, shiftTick: ticks.at(-1) };
  ctx.recorder.event('stage-elastic.shift', result);
  const ok = ticks[0]!.grew.join() === gate
    && duringCooldown.length >= 2 && duringCooldown.every(t => t.caps[gate] === c1[gate] && t.grew.length <= 1 && !t.grew.includes(gate))
    && result.landGrewDuringCooldown === 0
    && last[gate] < prev[gate] && last.land > prev.land && ticks.at(-1)!.grew.join() === 'land'
    && ticks.every(t => outside.every(st => t.caps[st] === old[st]));
  rmSync(root, { recursive: true, force: true });
  return ok ? { ok: true } : { ok: false, reason: 'gate-land-shift', diff: JSON.stringify(result) };
}

/** E4 run: review rounds go through the real review stage ledger; the allocator's own producer (recordAllocatorSignals) turns that
 *  ledger into the review signal row; stageSlotsTick reads it with no supply (no hosts · no unblocked reviewer). */
function noSupplyRun(root: string, withRounds: boolean) {
  const world = new StageSlotsWorld([]);
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  const path = stageSignalsPath(root);
  let previous: StageSlotsSnapshot | null = null;
  const ticks: Array<{ reviewRow: Record<string, unknown> | null; review: StageSlotsSnapshot['stages'][Stage]; land: StageSlotsSnapshot['stages'][Stage]; caps: Record<Stage, number> }> = [];
  for (let round = 0; round < 4; round++) {
    const at = new Date(world.now);
    if (withRounds) for (let pr = 0; pr < 3; pr++) {
      // the infinite review loop: the same finding fails every round and the author re-requests on a new head
      const head = String(round + 1).repeat(40);
      if (round > 0) recordReviewResult(io, { pr: 48001 + pr, head: String(round).repeat(40), actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'FAIL', must: ['same unresolved finding'] }, at);
      requestReview(io, { pr: 48001 + pr, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, at);
    }
    recordAllocatorSignals({ now: at, stateRoot: root, busy: false });
    appendSignal(path, row('land', world.now, 4, 40));
    const snapshot: StageSlotsSnapshot = stageSlotsTick({ now: world.now, policy, signalRows: readStageSignals(path), prev: previous, hosts: [],
      testHosts: [], implHosts: [], ghShareLeft: 0.8, review: { unblocked: [] } }).snapshot;
    const reviewRow = (readStageSignals(path) as Record<string, unknown>[]).filter(r => r.stage === 'review').at(-1) ?? null;
    ticks.push({ reviewRow, review: snapshot.stages.review, land: snapshot.stages.land, caps: caps(snapshot) });
    previous = snapshot;
    world.step(5);
  }
  return { ticks, reviewLedgerKey: join(root, 'stage-ledger', 'review.jsonl'), reviewRows: io.store.read().rows.filter(e => e.phase === 'result') };
}

async function noSupply(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // the review stage ledger lives outside the ops roots (like the earlier scene) — removed after the run
  const roots = [mkdtempSync('/tmp/stage-elastic-review-'), mkdtempSync('/tmp/stage-elastic-review-empty-')];
  const real = noSupplyRun(roots[0]!, true);
  const counterfactual = noSupplyRun(roots[1]!, false);
  for (const r of roots) rmSync(r, { recursive: true, force: true });
  const result = { real, counterfactual, reviewLedgerKey: real.reviewLedgerKey, reviewRows: real.reviewRows, observations: real.ticks };
  ctx.recorder.event('stage-elastic.no-supply', result);
  const blocked = (t: typeof real.ticks[number]) => 'blocked' in t.review && t.review.cap === 0 && t.review.blocked !== null && 'blocked' in t.land && t.land.cap === 0 && t.land.blocked === 'host-room';
  // the review row's waiting is the ledger's open requests (3 PRs stuck in rounds) — removing the rounds makes it 0 and the scene fails
  const fromLedger = real.ticks.every(t => t.reviewRow?.waiting === 3) && real.ticks.at(-1)!.reviewRow?.done !== undefined && real.reviewRows.length === 9;
  const inputMatters = counterfactual.ticks.every(t => (t.reviewRow?.waiting ?? 0) === 0);
  return fromLedger && inputMatters && real.ticks.every(blocked) && real.ticks.every(t => t.caps.review === 0 && t.caps.land === 0)
    ? { ok: true } : { ok: false, reason: 'no-supply-blocked', diff: JSON.stringify(result) };
}

export async function day(ctx: SimWorldScenarioContext, runTick: typeof tickTriggers = tickTriggers, onClose: () => void = () => {}): Promise<SimWorldScenarioOutcome> {
  const world = new StageSlotsWorld();
  const dayRoot = mkdtempSync(join(ctx.universeRoot, 'day-1208-'));
  const ledgerKey = stageSignalsPath(dayRoot);
  const gate = gateStageOf();
  appendSignal(ledgerKey, row('land', world.now, 4, 0));
  const before = tick(world, readStageSignals(ledgerKey), null);
  const triggerRoot = join(ctx.universeRoot, 'stage-elastic', 'trigger');
  const db = openTriggerRegistry(triggerRoot);
  const spot = spotWorld(join(ctx.universeRoot, 'stage-elastic', 'trigger-fleet'));
  spot.setPressure(true);
  // the trigger's identity comes from its own YAML (graph_id), not a literal in this scene
  const spotTriggerFile = 'graphs/triggers/guardian-spot-workers.yaml';
  const spotGraphId = (readGraphFile(resolve(import.meta.dir, '../../../..', spotTriggerFile)) as { graph_id: string }).graph_id;
  const decl: TriggerDecl = { graphId: spotGraphId, file: spotTriggerFile, owner: 'SIM-OWNER',
    condition: { predicate: parsePredicate({ kind: 'mismatch', name: 'stall', a: { json: '{stateRoot}/snapshot.json', field: 'v' }, b: { value: 'seats-with-pane' } }), cooldownMin: 0, onMaxWait: 'fire' },
    goal: { kind: 'ledger-line', path: '{stateRoot}/receipts.jsonl', contains: '"window":"{window}"' },
    goalDeadlineMin: 5, maxAttempts: 2, backoffSec: [60], cutoverAfter: 2, staleAfterMin: 30 };
  registerTrigger(db, decl, { now: new Date(world.now) });
  let releaseProbe!: (value: number) => void;
  let enteredProbe!: () => void;
  const entered = new Promise<void>(resolve => { enteredProbe = resolve; });
  const probe = new Promise<number>(resolve => { releaseProbe = resolve; });
  const probes: ConditionProbes = { now: () => new Date(world.now), watch: async () => null,
    mtimeMs: () => null, readJson: () => ({ v: 0 }), readLines: () => [], cells: async () => [], idleSeats: async () => [],
    landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
    lastMailAt: async () => null, seatsWithPane: async () => { enteredProbe(); return probe; } };
  const graphPath: string[] = [];
  const deps: TriggerTickDeps = { now: () => new Date(world.now), vars: { stateRoot: triggerRoot, seatState: triggerRoot }, probes,
    runGraph: async (_decl, _input, runId) => { graphPath.push(...await spot.walk('guardian-spot-workers')); return { status: 'done', runId }; },
    postCard: async () => 'card-none', scheduleAction: async () => {} };
  let completed = false;
  const stalledTick = Promise.resolve().then(() => runTick(db, deps)).then(
    events => { completed = true; return { events, error: null }; },
    error => { completed = true; return { events: null, error: String(error) }; },
  );
  let triggerEvents: NonNullable<Awaited<typeof stalledTick>['events']>;
  let pendingAtFiveHours = false;
  let stallRows = 0;
  try {
    const entry = await Promise.race([entered.then(() => 'entered' as const), stalledTick.then(() => 'finished' as const)]);
    if (entry === 'finished') {
      const result = await stalledTick;
      return { ok: false, reason: 'trigger-before-probe', diff: result.error ?? 'tick returned before probe entry' };
    }
    // U1 (Terra #44322): while the trigger tick is suspended on its probe for 5 h, the real gate producer keeps writing a row every
    // 5 min into the real signal ledger (12-08: the gate queue kept growing while nobody ticked).
    for (let m = 0; m < 300; m += 5) { world.step(5); gateDeskSignal(dayRoot, world.now, 40, caps(before)[gate]); }
    stallRows = stageSignals(readStageSignals(ledgerKey), gate).length;
    pendingAtFiveHours = !completed;
    releaseProbe(1);
    const result = await stalledTick;
    if (result.error || !result.events) return { ok: false, reason: 'trigger-tick-failed', diff: result.error ?? 'missing events' };
    triggerEvents = result.events;
  } finally {
    releaseProbe(1);
    await stalledTick;
    db.close();
    spot.restoreEnv();
    onClose();
  }
  const stale = landSlotsFrom(before, world.now, policy.snapshotMaxAgeMin);
  // Resume: the first tick reads the rows the stall accumulated — the gate grows on its sustained queue; land (last row 5 h old)
  // is blocked no-signal and holds; no other stage moves.
  const resumed = tick(world, readStageSignals(ledgerKey), before);
  const b = caps(before); const r = caps(resumed);
  const result = { suspendedMinutes: 300, pendingAtFiveHours, stallRows, triggerEvents, graphPath, before: b, resumed: r, staleSnapshot: stale, ledgerKey,
    gateWhy: 'why' in resumed.stages[gate] ? resumed.stages[gate].why : null, land: resumed.stages.land };
  ctx.recorder.event('stage-elastic.day-1208', result);
  const others = STAGES.filter(st => st !== gate).every(st => r[st] === b[st]);
  rmSync(dayRoot, { recursive: true, force: true });
  return pendingAtFiveHours && completed && stallRows === 60 && graphPath.includes('facts') && graphPath.includes('done') && stale === null
    && r[gate] > b[gate] && others && 'blocked' in resumed.stages.land && resumed.stages.land.blocked === 'no-signal'
    ? { ok: true } : { ok: false, reason: 'stalled-tick-gate', diff: JSON.stringify(result) };
}

async function reclaim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // The same unsatisfied land queue must drive both admission and refill.
  const pressure = new StageSlotsWorld([]);
  pressure.seed(4, []);
  pressure.signal(800);
  pressure.tick();
  const measured = pressure.land();
  const demand: StageSlots = { stages: { land: { cap: measured.cap, blocked: measured.blocked, kpi: { waitPerSlot: measured.kpi.waitPerSlot } } } };
  const world = spotWorld(ctx.universeRoot, { firstTries: 14, stageSlots: () => demand });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    const before = world.fleet().workers.filter(worker => worker.state === 'ready' && worker.market === 'spot').map(worker => worker.host);
    const callsBeforeWatch = world.calls.filter(call => call.startsWith('launch')).length;
    for (const host of before) world.cloud[host] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' };
    const watchPath = await world.walk('guardian-spot-watch');
    const gone = world.fleet().workers.filter(worker => worker.state === 'gone').map(worker => worker.host);
    const afterWatchLaunches = world.calls.filter(call => call.startsWith('launch')).length - callsBeforeWatch;
    world.tick(1);
    world.setPressure(true);
    // Seven losses hold the affected region. Supply a quote at the policy
    // ceiling for the alternate market through the real rate-table reader.
    const deps = world.deps();
    const lost = new Set(world.fleet().workers.map(worker => worker.provider));
    const rates = deps.policy.offers.filter(o => o.market === 'spot' && !lost.has(o.provider))
      .map(o => ['vm-spot', o.type, o.region, 'linux', o.maxHourlyUsd].join('\t'));
    const nextPath = await world.walk('guardian-spot-workers', { ...deps, ratesTsv: () => [deps.ratesTsv(), ...rates].join('\n') });
    const after = world.fleet().workers.filter(worker => worker.state === 'ready').map(worker => ({ host: worker.host, provider: worker.provider, ready: world.ready(worker.host) }));
    const nextLaunches = world.calls.filter(call => call.startsWith('launch')).length - callsBeforeWatch;
    const result = { before, watchPath, gone, afterWatchLaunches, demand: demand?.stages?.land, nextPath, after, nextLaunches,
      ledgerKey: join(world.root, 'spot-workers/fleet.json') };
    ctx.recorder.event('stage-elastic.reclaim', result);
    return before.length === 7 && gone.length === 7 && afterWatchLaunches === 0 && after.length === 7 && nextLaunches === 7
      && after.every(w => !lost.has(w.provider) && !before.includes(w.host) && w.ready === 'ready')
      ? { ok: true } : { ok: false, reason: 'spot-reclaim-refill', diff: JSON.stringify(result) };
  } finally {
    world.restoreEnv();
  }
}

type GraphDoc = { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe: string; max_visits: number }[]; edges: { from: string; map: Record<string, string> }[] };
const graphDoc = (name: string): GraphDoc => readGraphFile(resolve(import.meta.dir, `../../../../graphs/triggers/${name}.yaml`)) as GraphDoc;

/** The real test-stage (pregate lane) snapshot: queue 40 held for sustain_min with no lane room → blocked host-room. */
function gateBlockedSnapshot(now: number): StageSlotsSnapshot {
  const sustain = policy.stages.test!.sustainMin * 60_000;
  const rows = [now - sustain, now].map(at => row('test', at, policy.stages.test!.start, 40));
  return stageSlotsTick({ now, policy, signalRows: rows, prev: null, hosts: [], testHosts: [], implHosts: [], ghShareLeft: 0.8, review: null }).snapshot;
}

/** One guardian-spot-workers walk (real graph · real nodes) then one kpi-capacity walk whose spot facts are that run's facts.json. */
async function budgetChain(root: string, runRateUsd: number) {
  const world = spotWorld(root, { runRateUsd: () => runRateUsd });
  const spotCards: DecisionCard[] = [];
  const capacityCards: CardInput[] = [];
  try {
    world.setPressure(true);
    const deps = { ...world.deps(), raiseCard: (card: DecisionCard) => { spotCards.push(card); return true; } };
    const g = graphDoc('guardian-spot-workers');
    const path: string[] = []; const visits: Record<string, number> = {};
    let node = g.entry_node;
    while (!g.terminal_nodes.includes(node)) {
      const def = g.nodes.find(c => c.node_id === node);
      if (!def || (visits[node] = (visits[node] ?? 0) + 1) > def.max_visits) throw new Error(`invalid spot graph node ${node}`);
      path.push(node);
      const out = await runSpotNode(def.recipe.replace(/^cmd:res-spot-/, ''), deps, path);
      const next = g.edges.find(e => e.from === node)?.map[out.outcome];
      if (!next) throw new Error(`missing edge for ${node}:${out.outcome}`);
      node = next;
    }
    const now = new Date('2026-12-15T09:03:00Z');
    const snapshot = gateBlockedSnapshot(now.getTime());
    const capacity: KpiCapacityDeps = { now, root: join(root, 'capacity'), stateRoot: join(root, 'capacity-state'), policy: loadKpiCapacityPolicy(),
      targets: () => ({ lands: 20, greens: 10 }), measured: () => ({ lands: 8, greens: 4, from: 'sim pulse' }),
      stageSnapshot: () => snapshot as never, stageOwners: () => ({ test: 'GUARDIAN' }), fast: () => null, landRows: () => [],
      spot: () => {
        const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers/facts.json'), 'utf8')) as SpotFacts;
        const fleet = world.fleet();
        return { live: fleet.workers.filter(w => LIVE_SPOT.includes(w.state)).length, maxWorkers: deps.policy.fleet.maxWorkers, paceUsd: paceUsd(facts, fleet), budgetUsd: budgetUsd(deps.policy) };
      }, jev: null,
      openFast: () => ({ ok: true, detail: 'sim' }), raise: () => 'raised', raiseCard: card => { capacityCards.push(card); return true; } };
    const cg = graphDoc('kpi-capacity-autoscale');
    let current = cg.entry_node;
    for (let i = 0; i < 20 && !cg.terminal_nodes.includes(current); i++) {
      const def = cg.nodes.find(n => n.node_id === current);
      if (!def) throw new Error(`missing capacity node ${current}`);
      const out = await runKpiCapacityNode(def.recipe.replace('cmd:kpi-capacity-', ''), capacity);
      const next = cg.edges.find(e => e.from === current)?.map[out.outcome];
      if (!next) throw new Error(`missing capacity edge ${current}:${out.outcome}`);
      current = next;
    }
    return { path, deny: world.events().find(e => e.kind === 'guard-deny') ?? null, launches: world.calls.filter(c => c.startsWith('launch')).length,
      leases: world.fleet().workers.length, gateBlock: snapshot.stages.test && 'blocked' in snapshot.stages.test ? snapshot.stages.test.blocked : null,
      cards: [...spotCards.map(c => c.key), ...capacityCards.map(c => c.key)] };
  } finally { world.restoreEnv(); }
}

async function budget(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // E3: over the budget the real guardian graph denies the launch, and the real kpi-capacity graph — reading that run's spot
  // facts and the real gate (pregate lane) snapshot blocked on host room — raises exactly one decision card. Counterfactual:
  // the same chain under budget raises none, so the card comes from the denial, not from the snapshot alone.
  const limit = budgetUsd(loadSpotPolicy());
  const over = await budgetChain(join(ctx.universeRoot, 'over'), limit + 100);
  const under = await budgetChain(join(ctx.universeRoot, 'under'), 0);
  const result = { over, under, ledgerKey: join(ctx.universeRoot, 'over', 'spot-workers/events.jsonl') };
  ctx.recorder.event('stage-elastic.budget', result);
  const denied = over.deny !== null && typeof over.deny.deny === 'string' && over.deny.deny.includes('budget');
  return denied && over.launches === 0 && over.leases === 0 && over.gateBlock === 'host-room'
    && over.cards.length === 1 && over.cards[0] === 'host-room:test' && under.cards.length === 0
    ? { ok: true } : { ok: false, reason: 'budget-card', diff: JSON.stringify(result) };
}

async function doneWhen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const recovery = await reclaim(ctx);
  if (!recovery.ok) return recovery;
  const { stageTable } = await import('./stage-table.js');
  return stageTable(ctx);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-HETERO-M4-DONE-WHEN-PROOF', title: 'Refill outside the held market, then trace review and land growth in the weekly table', run: doneWhen },
  { id: 'M4-ELASTIC-L1-PER-STAGE', title: 'Each wired stage expands alone at its first eligible tick', run: perStage },
  { id: 'M4-ELASTIC-SHIFT-GATE-LAND', title: 'Gate (gate-desk signal) grows · land arrives while gate waits → land alone · gate steps down', run: shift },
  { id: 'M4-ELASTIC-SPOT-RECLAIM', title: 'Seven reclaimed workers are replenished on the next tick', run: reclaim },
  { id: 'M4-ELASTIC-BUDGET-CAP', title: 'Budget cap denies launches and raises one decision card', run: budget },
  { id: 'M4-ELASTIC-NO-SUPPLY', title: 'Review and landing pressure with no supply produce blocked reasons', run: noSupply },
  { id: 'M4-ELASTIC-DAY-1208', title: 'Five-hour clock stop followed by unwired gate pressure', run: day },
];
