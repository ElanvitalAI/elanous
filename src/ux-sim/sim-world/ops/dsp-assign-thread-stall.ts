// DSP-ASSIGN-THREAD-STALL — DSP assign thread keeps a progress floor and treats a hand shortage as lag 0
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). run() drives the REAL DSP tick (tickAgent + createBody
// from src/loop-agent/bodies/hand-steward.ts) against fake devices in ctx.universeRoot and checks each done-when
// line against independent literals (never values read back from the product as the expectation).
//
// C1: a tick whose observe (⊕ the elan brain turn inside it) spent the whole tick budget still runs the FIRST assign
//     (progress floor; threads.json assign.done ≥ 1). Only later items defer.
// C2: assign lag is pairing lag = min(oldest ready wait, oldest idle eligible hand wait). 0 when no idle eligible hand —
//     a shortage is the working_hands supply facet (GUARDIAN), never a loop-thread-backlog:dsp:assign incident, and no
//     three-tick stall (thread-over:assign stays 0 across 6 ticks).
// E1: idle hand without `since` · ready cell first observed this tick · budget spent with 2+ pairs (second defers).
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type Cell, type DspDeps, type Hand, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { buildWorkerCensus, type WorkingHandsKpi } from '../../../worker/census.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface ThreadsSnapshot {
  readonly kpi?: { readonly threadLagMin?: { readonly assign?: number | null } };
  readonly budget?: { readonly usedSec?: number };
  readonly threads?: readonly { readonly id: string; readonly done: number; readonly deferred: number; readonly over: number }[];
}

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function makeRoot(ctx: SimWorldScenarioContext | undefined, label: string): string {
  const base = ctx?.universeRoot ? join(ctx.universeRoot, 'dsp-assign-thread-stall') : join(tmpdir(), 'sim-dsp-assign-stall-');
  if (ctx?.universeRoot) {
    mkdirSync(base, { recursive: true });
    return mkdtempSync(join(base, `${label}-`));
  }
  return mkdtempSync(base);
}

function readThreadsFile(stateRoot: string): ThreadsSnapshot {
  return JSON.parse(readFileSync(join(stateRoot, 'loop-agents', 'dsp', 'threads.json'), 'utf8')) as ThreadsSnapshot;
}

function createHarness(
  ctx: SimWorldScenarioContext | undefined,
  label: string,
  opts: { startMs: number; hands: Hand[]; cells: Cell[]; slowObserveSec: number; assignSec?: number },
) {
  const stateRoot = makeRoot(ctx, label);
  const card = loadCard('dsp');
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const { policy: incidentPolicy, error: incidentPolicyError } = loadIncidentPolicy();
  if (!incidentPolicy) throw new Error(incidentPolicyError ?? 'incident policy missing');
  const incidents: IncidentIo = { stateRoot, policy: incidentPolicy, notify: () => {} };
  const posted: Array<{ key: string; to: string; body: string }> = [];
  const postedKeys = new Set<string>();
  const ports: AgentPorts = {
    memory,
    incidents,
    post: (key, to, body) => {
      if (postedKeys.has(key)) return null;
      postedKeys.add(key);
      posted.push({ key, to, body });
      return posted.length;
    },
    beat: () => {},
    speak: () => {},
    llm: null,
  };
  let hands = opts.hands.map(h => ({ ...h }));
  let cells = opts.cells.map(c => ({ ...c }));
  const hints: Record<string, Hint> = {};
  const dspPosts: Array<{ key: string; to: string; body: string }> = [];
  const wakes: Array<{ seat: string; cell: string; mailId: number | string }> = [];
  const workingHandsRows: Array<{ at: string; kpi: { working_hands_ratio: number | null }; facet: WorkingHandsKpi; line: string }> = [];
  let clockMs = opts.startMs;
  let observed = false;
  const assignSec = opts.assignSec ?? 0;

  const deps: DspDeps = {
    readHands: () => {
      observed = true;
      return hands.map(h => ({ ...h }));
    },
    readCells: () => {
      // The brain turn rides observe: the clock jumps once the board is read (the stall's slow observe).
      if (observed && opts.slowObserveSec > 0) clockMs += opts.slowObserveSec * 1000;
      observed = false;
      return { version: '0.4.10', cells: cells.map(c => ({ ...c })) };
    },
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => {
      if (assignSec > 0) clockMs += assignSec * 1000;
      hints[cell] = { seat, until: new Date(clockMs + 45 * 60_000).toISOString() };
    },
    unhint: cell => {
      if (!hints[cell]) return false;
      delete hints[cell];
      return true;
    },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }),
    post: (key, to, body) => {
      dspPosts.push({ key, to, body });
      return 700 + dspPosts.length;
    },
    wake: (seat, cell, mailId) => {
      wakes.push({ seat, cell, mailId });
      return 'wake typed';
    },
    readCensus: (now) => buildWorkerCensus({
      hands: hands.map(h => ({
        seat: h.seat,
        home: stateRoot,
        state: h.state,
        ...(h.cell ? { cell: h.cell } : {}),
        ...(h.since !== undefined ? { since: h.since } : {}),
      })),
      discovery: null,
      registry: [],
      policy: null,
      census: null,
      now: now.getTime(),
    }),
    writeWorkingHands: (row) => { workingHandsRows.push(row); },
    clock: () => clockMs,
  };

  return {
    stateRoot, card, memory, incidents, ports, posted, dspPosts, wakes, workingHandsRows, hints,
    body: createBody({ stateRoot, card }, deps),
    setClock: (ms: number) => { clockMs = ms; },
    setHands: (next: Hand[]) => { hands = next.map(h => ({ ...h })); },
    setCells: (next: Cell[]) => { cells = next.map(c => ({ ...c })); },
  };
}

/** C1: slow observe spending the whole tick budget still runs the first assign (progress floor; assign.done ≥ 1). */
async function c1SlowObserveRunsFirstAssign(ctx: SimWorldScenarioContext | undefined): Promise<SimWorldScenarioOutcome> {
  const startMs = Date.parse('2026-12-09T06:54:00Z');
  const h = createHarness(ctx, 'c1', {
    startMs,
    slowObserveSec: 84.5,
    hands: [{ seat: 'HAND-06', state: 'idle', since: startMs - 20 * 60_000 }],
    cells: [{ id: 'RDY-1', title: 'ready cell one', status: 'yellow', priority: 'P0', paths: [] }],
  });
  const res = await tickAgent(h.card, h.body, h.ports, new Date(startMs));
  if (res.acted.length !== 1) return fail('C1-acted-count', res.acted);
  if ((res.deferred ?? []).length !== 0) return fail('C1-unexpected-deferred', res.deferred);
  if (h.hints['RDY-1']?.seat !== 'HAND-06') return fail('C1-hint-missing', h.hints);
  const snap = readThreadsFile(h.stateRoot);
  const assignThread = snap.threads?.find(t => t.id === 'assign');
  // Independent literal: one assign completed, none deferred, after an observe that spent the 45s tick budget.
  if (!assignThread || assignThread.done < 1 || assignThread.deferred !== 0) return fail('C1-threads-json', snap);
  if ((snap.budget?.usedSec ?? 0) < 84) return fail('C1-budget-not-spent', snap.budget);
  return { ok: true };
}

/** E1: hand without `since`, cell first seen this tick, budget spent with 2+ pairs — first runs, second defers. */
async function e1SecondPairDefers(ctx: SimWorldScenarioContext | undefined): Promise<SimWorldScenarioOutcome> {
  const startMs = Date.parse('2026-12-09T07:00:00Z');
  const h = createHarness(ctx, 'e1', {
    startMs,
    slowObserveSec: 84.5,
    // Each assign itself costs 30s, so the act-phase dispatch budget (45s) and the assign slice (25s) are spent
    // by the first pair. The progress floor still runs that first pair; the second defers.
    assignSec: 30,
    hands: [
      { seat: 'HAND-01', state: 'idle' },
      { seat: 'HAND-02', state: 'idle', since: startMs - 10 * 60_000 },
    ],
    cells: [
      { id: 'RDY-A', title: 'ready cell A', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'RDY-B', title: 'ready cell B', status: 'yellow', priority: 'P1', paths: [] },
    ],
  });
  const res = await tickAgent(h.card, h.body, h.ports, new Date(startMs));
  if (res.acted.length !== 1) return fail('E1-first-must-run', res.acted);
  if ((res.deferred ?? []).length !== 1) return fail('E1-second-must-defer', res.deferred);
  if (Object.keys(h.hints).length !== 1) return fail('E1-only-one-hint', h.hints);
  // Longest-idle hand (HAND-02, 10 min) takes the highest-priority cell (RDY-A). HAND-01 has no `since`.
  if (h.hints['RDY-A']?.seat !== 'HAND-02' || h.hints['RDY-B']) return fail('E1-first-pair-order', h.hints);
  if (h.dspPosts.length !== 1 || h.dspPosts[0]?.to !== 'HAND-02') return fail('E1-only-one-post', h.dspPosts);
  if (h.wakes.length !== 1 || h.wakes[0]?.seat !== 'HAND-02' || h.wakes[0]?.cell !== 'RDY-A') return fail('E1-only-one-wake', h.wakes);
  const snap = readThreadsFile(h.stateRoot);
  const assignThread = snap.threads?.find(t => t.id === 'assign');
  if (!assignThread || assignThread.done !== 1 || assignThread.deferred !== 1) return fail('E1-assign-counters', snap);
  // Both cells were first observed this tick → ready wait 0, so pairing lag = min(0, hand wait) = 0.
  if (snap.kpi?.threadLagMin?.assign !== 0) return fail('E1-first-observed-lag-not-zero', snap.kpi);
  return { ok: true };
}

/** C2: pairing lag = min(oldest ready wait, oldest idle eligible hand wait), including a hand with no `since`. */
async function c2PairingLagFormula(ctx: SimWorldScenarioContext | undefined): Promise<SimWorldScenarioOutcome> {
  const startMs = Date.parse('2026-12-09T08:00:00Z');
  // Case A: oldest ready cell waited 40m, oldest idle hand waited 12m → pairing lag = 12.
  const h1 = createHarness(ctx, 'c2-min-hand', {
    startMs,
    slowObserveSec: 0,
    hands: [{ seat: 'HAND-08', state: 'working', cell: 'BUSY' }],
    cells: [
      { id: 'RDY-WAIT', title: 'waiting cell', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'BUSY', title: 'busy cell', status: 'yellow', paths: [] },
    ],
  });
  await tickAgent(h1.card, h1.body, h1.ports, new Date(startMs));
  const t2 = startMs + 40 * 60_000;
  h1.setClock(t2);
  h1.setCells([
    { id: 'RDY-WAIT', title: 'waiting cell', status: 'yellow', priority: 'P0', paths: [] },
    { id: 'RDY-NEW', title: 'newly ready cell', status: 'yellow', priority: 'P1', paths: [] },
    { id: 'BUSY', title: 'busy cell', status: 'yellow', paths: [] },
  ]);
  h1.setHands([
    { seat: 'HAND-08', state: 'idle', since: t2 - 12 * 60_000 },
    { seat: 'HAND-08B', state: 'idle', since: t2 - 2 * 60_000 },
  ]);
  await tickAgent(h1.card, h1.body, h1.ports, new Date(t2));
  const snap1 = readThreadsFile(h1.stateRoot);
  if (snap1.kpi?.threadLagMin?.assign !== 12) return fail('C2-min-hand-lag', snap1.kpi);

  // Case B: ready cell waited 8m, idle hand waited 60m → pairing lag = 8.
  const h2 = createHarness(ctx, 'c2-min-cell', {
    startMs,
    slowObserveSec: 0,
    hands: [{ seat: 'HAND-09', state: 'working', cell: 'BUSY' }],
    cells: [
      { id: 'RDY-SHORT', title: 'short wait cell', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'BUSY', title: 'busy cell', status: 'yellow', paths: [] },
    ],
  });
  await tickAgent(h2.card, h2.body, h2.ports, new Date(startMs));
  const t3 = startMs + 8 * 60_000;
  h2.setClock(t3);
  h2.setHands([{ seat: 'HAND-09', state: 'idle', since: t3 - 60 * 60_000 }]);
  await tickAgent(h2.card, h2.body, h2.ports, new Date(t3));
  const snap2 = readThreadsFile(h2.stateRoot);
  if (snap2.kpi?.threadLagMin?.assign !== 8) return fail('C2-min-cell-lag', snap2.kpi);

  // Case C: ready cell waited 20m, idle hand has no `since` (treated as Infinity) → pairing lag = 20.
  const h3 = createHarness(ctx, 'c2-no-since', {
    startMs,
    slowObserveSec: 0,
    hands: [{ seat: 'HAND-10', state: 'working', cell: 'BUSY' }],
    cells: [
      { id: 'RDY-NOSINCE', title: 'no since cell', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'BUSY', title: 'busy cell', status: 'yellow', paths: [] },
    ],
  });
  await tickAgent(h3.card, h3.body, h3.ports, new Date(startMs));
  const t4 = startMs + 20 * 60_000;
  h3.setClock(t4);
  h3.setHands([{ seat: 'HAND-10', state: 'idle' }]);
  await tickAgent(h3.card, h3.body, h3.ports, new Date(t4));
  const snap3 = readThreadsFile(h3.stateRoot);
  if (snap3.kpi?.threadLagMin?.assign !== 20) return fail('C2-no-since-lag', snap3.kpi);
  return { ok: true };
}

/** C2 · U1: 0 idle hands + ready cells across 6 ticks → lag 0, no thread-over:assign, no backlog incident. */
async function u1ZeroIdleHandsSixTicksNoBacklog(ctx: SimWorldScenarioContext | undefined): Promise<SimWorldScenarioOutcome> {
  const startMs = Date.parse('2026-12-09T09:00:00Z');
  const h = createHarness(ctx, 'u1-shortage', {
    startMs,
    slowObserveSec: 0,
    hands: [{ seat: 'HAND-06', state: 'working', cell: 'BUSY' }],
    cells: [
      { id: 'RDY-1', title: 'ready one', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'RDY-2', title: 'ready two', status: 'yellow', priority: 'P1', paths: [] },
      { id: 'BUSY', title: 'busy cell', status: 'yellow', owner: 'HAND-06', paths: [] },
    ],
  });
  for (let i = 0; i < 6; i++) {
    const tickMs = startMs + i * 30 * 60_000;
    h.setClock(tickMs);
    await tickAgent(h.card, h.body, h.ports, new Date(tickMs));
    const backlog = readIncidents(h.incidents).filter(inc => inc.key === 'loop-thread-backlog:dsp:assign');
    if (backlog.length > 0) return fail('U1-backlog-incident-raised', { tick: i, incidents: backlog });
    const snap = readThreadsFile(h.stateRoot);
    // Independent literal: a shortage is not a backlog, so assign lag stays 0 (≤ the 15 min target) and over stays 0.
    if (snap.kpi?.threadLagMin?.assign !== 0) return fail('U1-lag-not-zero', { tick: i, kpi: snap.kpi });
    const assignThread = snap.threads?.find(t => t.id === 'assign');
    if (!assignThread || assignThread.done !== 0 || assignThread.over !== 0) return fail('U1-assign-thread-unexpected', { tick: i, assignThread });
    const wh = h.workingHandsRows[i];
    if (
      !wh ||
      wh.kpi.working_hands_ratio !== 1 ||
      wh.facet.working !== 1 ||
      wh.facet.idle !== 0 ||
      wh.facet.ready !== 2 ||
      wh.facet.causes.supply !== 2 ||
      wh.facet.causes.assign !== 0 ||
      wh.facet.owners.supply !== 'GUARDIAN'
    ) return fail('U1-working-hands-supply-facet', { tick: i, wh });
  }
  const handsShort = h.posted.find(p => p.key.startsWith('dsp:hands-short:') && p.body.includes('일꾼 부족'));
  if (!handsShort) return fail('U1-hands-short-handoff-missing', h.posted);
  const state = h.memory.readState();
  if (Number(state.marks?.['thread-over:assign'] ?? '0') !== 0) return fail('U1-state-mark-thread-over', state.marks);
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-ASSIGN-THREAD-STALL',
  title: 'DSP assign thread keeps a progress floor and treats a hand shortage as lag 0',
  async run(ctx) {
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 0, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
    for (const step of [c1SlowObserveRunsFirstAssign, e1SecondPairDefers, c2PairingLagFormula, u1ZeroIdleHandsSixTicksNoBacklog]) {
      const out = await step(ctx);
      if (!out.ok) return out;
    }
    ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 4, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
}];
