import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
// SIM-WORLD supervisors · FLEET-HOST-MULTI-BATCH — GOAL-FLEET-HOST-MULTI-BATCH-PROOF (contract C1 · C2 · E1 · E2 · E3 · U1).
// OP 12-11 21:5x (fleet-conductor events.jsonl): 11 free slots · 7 goals waiting · the 32-core hand host took one goal per
// 20 min — any placed batch made the host «busy» and a mission placement stopped at one goal; the graph ran place before harvest.
// Drives the REAL node bodies (src/kit/fleet-conductor/graph-nodes.ts) with the REAL policy and graph file, fake ports:
// - C1 · E2 · U1: queue 7 verified goals · one free 32-core host (load 4) on the mission path → min(7, cap) = 5 missions placed in
//   ONE tick on that host (ledger: 5 placed batches) · the same world with the cap at 1 (the old «one batch per host») = 1.
//   A capsule host that already runs a batch still takes a new one while it has batch room.
// - C2: the graph file walks harvest before execution ⊕ place · a host at its batch cap with one finished batch frees that room in
//   the same tick (harvest → place) and takes a new batch.
// - E1: a host already running a batch whose load/cpu ≥ placement.host_load_per_cpu_max takes no new batch, slots or not.
// - E3: a held host (ledger hostHolds until > now) takes none.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger,
  type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { BatchHost } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOST = 'hand-big';
const NOW = new Date('2026-12-11T13:00:00.000Z');
const RUN = 'sim-multi-batch';
const big = (load1: number): BatchHost => ({ hostname: HOST, cpus: 32, load1, totalRamMb: 384 * 1024, freeRamMb: 360 * 1024 });

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff) });

function makeRoot(ctx: SimWorldScenarioContext | undefined, label: string): string {
  const base = ctx?.universeRoot ? join(ctx.universeRoot, 'fleet-host-multi-batch') : tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, `${label}-`));
}

const goal = (i: number): GoalRow => ({
  id: `CELL-${i}`, title: `Cell ${i}`, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal',
  done: '', why: '', status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [],
  goal: 'Make it real. Commit; push; `gh pr create --draft`.',
});
const placedBatch = (id: string, over: Partial<BatchRow> = {}): BatchRow => ({
  id, host: HOST, goals: [], at: new Date(NOW.getTime() - 30 * 60_000).toISOString(), state: 'placed', account: null, ...over,
});

interface World {
  readonly d: ConductorDeps;
  readonly missions: string[];
  readonly capsules: Array<{ batch: string; goals: number }>;
}

export function world(ctx: SimWorldScenarioContext | undefined, label: string, input: {
  goals: number; batches?: Record<string, BatchRow>; mission?: boolean; load1?: number; cap?: number;
  holds?: Record<string, { until: string; why: string; at: string }>; readBatch?: ConductorPorts['readBatch'];
}): World {
  const dir = makeRoot(ctx, label);
  const loaded = loadFleetConductorPolicy();
  const policy = { ...loaded, yield: { ...loaded.yield, capsuleShare: 0 }, // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
    placement: { ...loaded.placement, ...(input.cap ? { hostBatchesMax: input.cap } : {}) } };
  const goals = Object.fromEntries(Array.from({ length: input.goals }, (_, i) => [`CELL-${i}`, goal(i)]));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: input.batches ?? {}, pregates: {}, ...(input.holds ? { hostHolds: input.holds } : {}) }));
  if (input.mission) writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: RUN, paths: { local: { implement: 'mission' }, spot: {} }, limited: { local: false, spot: false } }));
  const missions: string[] = [];
  const capsules: Array<{ batch: string; goals: number }> = [];
  const facts = big(input.load1 ?? 4);
  const unexpected = () => { throw new Error('unexpected conductor port in the multi-batch scene'); };
  const ports: ConductorPorts = {
    boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
    pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: () => false,
    prView: () => null,
    hosts: admittedWorkers([HOST], { [HOST]: facts.load1! / facts.cpus }),
    preemptible: () => false,
    batchHost: () => facts,
    accountPin: () => ({ account: null, why: 'sim' }),
    readBatch: input.readBatch ?? (() => null),
    launch: (_h, batch, gs) => { capsules.push({ batch, goals: gs.length }); return { ok: true, detail: 'started' }; },
    ...(input.mission ? {
      missionAvailable: () => ({ door: 'native' as const, why: 'Codex and GitHub authenticated' }),
      readMission: (_host: string, _batch: string, id?: string) => ({ status: 'running' as const, id }),
      launchMission: (_h: string, batch: string) => { missions.push(batch); return { ok: true as const, id: `m-${missions.length}` }; },
    } : {}),
  };
  return { d: { now: NOW, dir, runId: RUN, policy, ports }, missions, capsules };
}

const placedOn = (d: ConductorDeps): number => Object.values(readLedger(d).batches).filter(b => b.state === 'placed' && b.host === HOST).length;

/** C1 · E2 · U1: 7 waiting · one free 32-core host · the mission path → 5 in one tick (cap) · the old one-batch rule → 1. */
function c1MissionPathFillsBatchRoom(ctx?: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const now = world(ctx, 'c1-new', { goals: 7, mission: true });
  const out = nodePlace(now.d);
  const cap = Math.min(now.d.policy.placement.hostBatchesMax, Math.floor(32 / now.d.policy.placement.hostCoresPerBatch));
  if (cap !== 5) return fail('C1: the shipped policy does not give a 32-core host 5 batches', { cap });
  if (out.outcome !== 'placed' || now.missions.length !== 5) return fail('C1/E2: 7 waiting goals did not become 5 missions on the free host in one tick', { out, missions: now.missions });
  if (placedOn(now.d) < 3) return fail('U1: the ledger does not show ≥3 placed batches on the host after one tick', { placed: placedOn(now.d) });
  const left = Object.values(readLedger(now.d).goals).filter(g => g.status === 'verified').length;
  if (left !== 2) return fail('C1: the goals past the batch room did not wait for the next tick', { left });
  const old = world(ctx, 'c1-old', { goals: 7, mission: true, cap: 1 });
  nodePlace(old.d);
  if (old.missions.length !== 1) return fail('C1: the one-batch rule (cap 1) did not reproduce the 12-11 single goal', { missions: old.missions });
  // a capsule host already running a batch still takes a new one while it has batch room (old code: «busy»)
  const cap2 = world(ctx, 'c1-capsule', { goals: 3, batches: { running: placedBatch('running') } });
  const c = nodePlace(cap2.d);
  if (c.outcome !== 'placed' || cap2.capsules.length !== 1 || cap2.capsules[0]!.goals !== 3 || placedOn(cap2.d) !== 2) {
    return fail('C1: a host with one batch running and batch room left took no new capsule batch', { c, capsules: cap2.capsules });
  }
  return { ok: true };
}

type ConductorGraph = { edges: Array<{ from: string; map: Record<string, string> }> };
/** Both answers of the harvest have a way on. Steps may stand in between; whatever a step answers, the way leads through «execution» to the placement and never back. */
function harvestBeforePlace(graph: ConductorGraph): boolean {
  const edge = (from: string) => graph.edges.find(e => e.from === from)?.map ?? {};
  const ways = (from: string, seen: readonly string[] = []): string[][] => from === 'place' || seen.includes(from) ? [[...seen, from]]
    : [...new Set(Object.values(edge(from)))].flatMap(next => ways(next, [...seen, from]));
  const harvest = edge('harvest');
  return edge('verify').pass === 'harvest' && !!harvest.ok && !!harvest.none && ways('harvest').every(way => way.slice(-2).join() === 'execution,place')
    && !Object.values(edge('place')).some(n => n === 'harvest');
}

/** C2: harvest before place in the graph file · a host at its cap with one finished batch takes a new batch in the same tick. */
function c2HarvestFreesRoomSameTick(ctx?: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const graph = readGraphFile(join(import.meta.dir, '../../../../graphs/triggers/fleet-conductor.yaml')) as ConductorGraph;
  if (!harvestBeforePlace(graph)) return fail('C2: the conductor graph does not walk harvest before execution ⊕ place', graph.edges);
  // The reader notices a graph that lost one of the two answers of the harvest, and one that leads past «execution».
  const changed = (map: (old: Record<string, string>) => Record<string, string>): ConductorGraph => ({ edges: graph.edges.map(e => e.from === 'harvest' ? { ...e, map: map(e.map) } : e) });
  const without = (answer: string) => changed(old => Object.fromEntries(Object.entries(old).filter(([k]) => k !== answer)));
  for (const [what, broken] of Object.entries({ 'no «none»': without('none'), 'no «ok»': without('ok'), 'straight to place': changed(old => ({ ...old, none: 'place' })) })) {
    if (harvestBeforePlace(broken)) return fail(`C2: a graph with a lost way passes: ${what}`, broken.edges.find(e => e.from === 'harvest'));
  }
  const full = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`b${i}`, placedBatch(`b${i}`, { goals: [`OLD-${i}`] })]));
  const done = (id: string) => `batch summary line\n${JSON.stringify({ plan: { slots: { slots: 5 } }, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=${60000 + Number(id.slice(4))} head=${'a'.repeat(12)} expect=green` }] })}`;
  const w = world(ctx, 'c2', { goals: 1, batches: full, readBatch: (_h, batch) => (batch === 'b0' ? done('OLD-0') : null) });
  const ledger = readLedger(w.d);
  for (let i = 0; i < 5; i++) ledger.goals[`OLD-${i}`] = { ...goal(i), id: `OLD-${i}`, status: 'placed', batch: `b${i}`, host: HOST };
  writeFileSync(join(w.d.dir, 'ledger.json'), JSON.stringify(ledger));
  const before = nodePlace(w.d);
  if (before.outcome !== 'none' || w.capsules.length) return fail('C2: a host at its batch cap still took a batch before harvest', { before });
  nodeHarvest(w.d);
  if (placedOn(w.d) !== 4) return fail('C2: harvest did not free the finished batch', { placed: placedOn(w.d) });
  const after = nodePlace(w.d);
  if (after.outcome !== 'placed' || w.capsules.length !== 1) return fail('C2: the room harvest freed was not placed in the same tick', { after });
  return { ok: true };
}

/** E1 · E3: a hot host already running a batch and a held host take nothing. */
function edgesHotAndHeld(ctx?: SimWorldScenarioContext): SimWorldScenarioOutcome {
  const w = world(ctx, 'e1', { goals: 3, mission: true, load1: 28, batches: { running: placedBatch('running') } });
  const hot = nodePlace(w.d);
  if (hot.outcome === 'placed' || w.missions.length || w.capsules.length) return fail('E1: a hot host with a batch running took another', { hot });
  const h = world(ctx, 'e3', { goals: 3, mission: true, holds: { [HOST]: { until: new Date(NOW.getTime() + 30 * 60_000).toISOString(), why: 'infra', at: NOW.toISOString() } } });
  const held = nodePlace(h.d);
  if (held.outcome === 'placed' || h.missions.length || h.capsules.length) return fail('E3: a held host took a batch', { held });
  return { ok: true };
}

export async function runFleetHostMultiBatchProof(ctx?: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const step of [c1MissionPathFillsBatchRoom, c2HarvestFreesRoomSameTick, edgesHotAndHeld]) {
    const out = step(ctx);
    ctx?.recorder.event('fleet-host-multi-batch.step', { step: step.name, ok: out.ok });
    if (!out.ok) return out;
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FLEET-HOST-MULTI-BATCH-PROOF',
  title: 'A host takes up to its batch room in one tick (7 waiting → 5 missions on a 32-core host) · harvest frees room before place · hot / held hosts take none',
  run: ctx => runFleetHostMultiBatchProof(ctx),
}];
