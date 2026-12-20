import type { SimWorldScenario } from '../types.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody as dspBody } from '../../../loop-agent/bodies/hand-steward.js';
import { createBody as doctorBody, liveDeps as doctorPorts, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { pregateLane } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { tickTimeoutMs } from '../../../kit/tick-clock/index.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrCellBinding } from '../../../land-graph/cell-link.js';
import type { ButlerPorts, ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';

const SEC = 1000; // ms per second
const T0 = Date.parse('2026-12-07T00:00:00.000Z'); // the tick process start (any fixed instant)
const SIGN_SEC = 1; // virtual seconds per judgment in the 500-cell fixture
const POLICIES = { tick_wall_budget_sec: 210, tick_tail_reserve_sec: 10, tick_finish_reserve_sec: 10, brain_timeout_sec: 90 }; // mission fixture, 200 available item-seconds
const head = (n: number): string => n.toString(16).padStart(40, '0');
const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });

export function judgeWorld(o: { cells: number; root?: string; delayedCases?: boolean; seed?: number }) {
  const root = o.root ?? mkdtempSync(join(tmpdir(), 'judge-presign-'));
  const cells = new Map<string, CellIn>(); const facts = new Map<number, PrFacts>(); const factsByCell = new Map<string, PrFacts>();
  for (let i = 1; i <= o.cells; i++) {
    const id = `PS-${i}`; const pr = 43800 + i + (o.seed ?? 0) * o.cells; const h = head(i); // 출처: #43868 synthetic PR numbers for the scene
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: o.delayedCases ? null : { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } }); // 출처: #43323 seeded green receipt
    factsByCell.set(id, facts.get(pr)!);
  }
  let now = T0;
  let start = T0;
  const mem = fileMemory(root);
  const portsMemory = { ...mem, appendCase(row: Parameters<typeof mem.appendCase>[0]) {
    if (o.delayedCases && row.kind === 'not-signed') {
      now += SEC;
      if (now - start >= POLICIES.tick_wall_budget_sec * SEC) throw new Error('trigger deadline before last-tick');
    }
    mem.appendCase(row);
  } };
  const ports: ButlerPorts = {
    memory: portsMemory, merged: new Set(facts.keys()), clockMs: () => now,
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => { const f = factsByCell.get(c.id); return f ? new Map([[f.pr, f]]) : new Map(); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { now += SIGN_SEC * SEC; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' })) }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  } as ButlerPorts;
  const io: JudgeButlerTickIo = {
    nowMs: () => now,
    processStartMs: () => start,
    early: () => ({ ...POLICIES }),
    compiled: () => null,
    lock: () => ({ held: false, release() {} }) as never,
    liveContext: () => {
      const view: ButlerView = { now: new Date(now), version: '0.4.8', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: null };
      return { view, ports, inbox: null, store: null, stateRoot: root, close() {} } as never;
    },
    cards: () => undefined as never,
    voiceLlm: () => null,
    phaseBegin: () => null,
    recovery: () => null,
    smart: async () => null,
    inboxPass: async () => null,
    beat: () => {},
    liveWaitCells: async () => null,
    journalRollup: async () => {},
    l0: () => 'OP',
  };
  const tick = async () => {
    start = now;
    await judgeButlerTickWith(io)({ stateRoot: root });
    return JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')) as { at: string; partial?: boolean; signed: string[]; budget: { tickSec: number; phases: Record<string, number> } };
  };
  return { root, tick, ports, cells, now: () => now, advance(ms: number) { now += ms; }, dispose: () => rmSync(root, { recursive: true, force: true }) };
}



export async function observeJudgeProgress(seed: number, delayedCases: boolean) {
  const w = judgeWorld({ seed, cells: 500, delayedCases }); // mission event fixture
  try {
    const mem = fileMemory(w.root);
    const partial: boolean[] = [];
    const carry: number[] = [];
    const work: number[] = [];
    const ticks: string[] = [];
    const signed = new Set<string>();
    for (const _ of [1, 2, 3]) { // mission 3-wake contract
      const report = await w.tick();
      const state = mem.readState();
      ticks.push(report.at);
      partial.push(report.partial === true);
      carry.push((delayedCases ? state.reportCarry : state.signCarry)?.length ?? 0);
      work.push(report.budget.tickSec);
      for (const cell of report.signed) signed.add(cell);
    }
    const unique = delayedCases ? new Set(mem.cases(500).filter(c => c.kind === 'not-signed').map(c => c.subject)).size : signed.size;
    return { work, partial, carry, unique, heartbeats: new Set(ticks).size };
  } finally { w.dispose(); }
}

export async function observeDspEdge(seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'dsp-budget-edge-'));
  try {
    const base = loadCard('dsp');
    const card = { ...base, policies: { ...base.policies, tick_wall_budget_sec: 6, tick_act_reserve_sec: 2, tick_maintenance_reserve_sec: 1, tick_finish_reserve_sec: 1 } }; // fixture slices: 2s observe, 2s act, 1s maintenance, 1s finish
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const warnings: string[] = [];
    const ports: AgentPorts = { memory, speak: s => { warnings.push(s); }, post: () => null, beat: () => {}, llm: null };
    const wakeCalls: number[] = [];
    const confirmed: Array<boolean | null> = [];
    const partial: boolean[] = [];
    let clock = T0;
    for (const slow of [true, true, false, false]) { // two slow wakes then two measured wakes
      const now = new Date(clock + SEC);
      clock = now.getTime();
      const hand = `HAND-${seed}-${clock}`;
      const cell = `READY-${clock}`; // distinct ready work survives the previous wake
      const body = dspBody({ stateRoot: root, card }, {
        readHands: () => [{ seat: hand, state: 'idle' }],
        readCells: () => ({ version: '0.4.8', cells: [{ id: cell, title: cell, status: 'yellow', paths: [] }] }),
        readHints: () => ({}),
        readCensus: () => { if (slow) clock += 2 * SEC; return null; }, // spends the observation slice
        hint: () => {}, unhint: () => false, modelFor: () => ({ line: '', tier: 'easy' }),
        post: () => seed, wake: () => { wakeCalls.push(tickTimeoutMs(10 * SEC)); return 'woken'; },
      });
      const report = await runLockedTick(memory.root, () => tickAgent(card, body, ports, now, { clockMs: () => clock }), () => new Date(clock));
      if ('skipped' in report) throw new Error('isolated DSP tick was locked');
      confirmed.push(memory.readState().kpiOk);
      partial.push(report.partial === true);
    }
    const saved = JSON.parse(readFileSync(join(memory.root, 'last-tick.json'), 'utf8')) as { at: string };
    return { partial, confirmed, wakeCalls, breaches: warnings.filter(s => s.startsWith('⚠️')).length, heartbeat: saved.at === new Date(clock).toISOString() };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function observeDoctorProgress(seed: number) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-budget-core-'));
  try {
    const base = loadCard('run-doctor');
    const card = { ...base, policies: { ...base.policies, tick_budget_sec: 25 } }; // two complete 10s archive reads and a 5s clipped read
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => null, beat: () => {}, llm: null };
    const lane = pregateLane('PREGATE-RED', root);
    const timeouts: number[] = [];
    for (const n of [1, 2, 3, 4, 5]) { // five archives across three ticks
      const dir = join(lane, `${41_000 + seed * 5 + n}-abcdef123456-host-a`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ stages: ['focused'] }));
      utimesSync(dir, new Date(T0), new Date(T0));
    }
    let clock = T0;
    const partial: boolean[] = [];
    const carry: number[] = [];
    const ticks: string[] = [];
    for (const _ of [1, 2, 3]) { // mission 3-wake contract
      const now = new Date(clock + SEC);
      clock = now.getTime();
      const reader = doctorPorts(root, card.address, {
        seatRoot: root,
        spawnReceipt(_command, _args, { timeout }) {
          timeouts.push(timeout!);
          clock += timeout!;
          return timeout === 10 * SEC ? { status: 0, stdout: '{"steps":[{"exit":1}]}' }
            : { status: null, stdout: '', error: Object.assign(new Error('tar timed out'), { code: 'ETIMEDOUT' }) };
        },
      });
      const deps: RunDoctorDeps = {
        monotonicNow: () => clock, redGates: reader.redGates, greens: () => new Map(), failedRuns: () => [],
        hosts: () => [], inflight: () => false, diagnoses: () => [], retries: () => [],
        writeDiagnosis: () => {}, recordRunVisit: () => {}, recordRetry: () => {}, retry: () => ({ ok: false, line: 'no hosts' }),
      };
      const report = await runLockedTick(memory.root, () => tickAgent(card, doctorBody({ stateRoot: root, card }, deps), ports, now, { clockMs: () => clock }), () => new Date(clock));
      if ('skipped' in report) throw new Error('isolated doctor tick was locked');
      partial.push(report.partial === true);
      carry.push(memory.readState().marks?.['pending:red-receipts']?.split('\n').length ?? 0);
      ticks.push((JSON.parse(readFileSync(join(memory.root, 'last-tick.json'), 'utf8')) as { at: string }).at);
    }
    return { partial, carry, timeouts, heartbeats: new Set(ticks).size };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const expectedDsp = { partial: [true, true, false, false], confirmed: [null, null, false, false], wakeCalls: [2000, 2000, 4000, 4000], breaches: 1, heartbeat: true };
const expectedJudge = { work: [200, 200, 100], partial: [true, true, false], carry: [300, 100, 0], unique: 500, heartbeats: 3 };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-TICK-BUDGET-RESUME',
    title: 'Slow case writes, RED receipts and dispatch keep their tick heartbeat',
    async run(ctx) {
      const judge = await observeJudgeProgress(ctx.seed, true);
      const doctor = await observeDoctorProgress(ctx.seed);
      const dsp = await observeDspEdge(ctx.seed);
      const expectedDoctor = { partial: [true, true, false], carry: [3, 1, 0], timeouts: [10000, 10000, 5000, 10000, 10000, 5000, 10000], heartbeats: 3 };
      const observed = { judge, doctor, dsp };
      ctx.recorder.event('tick-budget-resume', observed);
      return same(judge, expectedJudge) && same(doctor, expectedDoctor) && same(dsp, expectedDsp)
        ? { ok: true } : { ok: false, reason: 'tick-progress', diff: JSON.stringify(observed) };
    },
  },
  {
    id: 'DSP-TICK-BUDGET-RESUME-EDGES',
    title: 'Dispatch keeps time after observation and the first measured breach speaks once',
    async run(ctx) {
      const observed = await observeDspEdge(ctx.seed);
      ctx.recorder.event('tick-budget-edges', observed);
      return same(observed, expectedDsp) ? { ok: true } : { ok: false, reason: 'phase-or-kpi', diff: JSON.stringify(observed) };
    },
  },
  {
    id: 'DSP-TICK-BUDGET-RESUME-EVENT',
    title: '500 delayed criterion judgments complete over three real judge wakes',
    async run(ctx) {
      const observed = await observeJudgeProgress(ctx.seed, false);
      ctx.recorder.event('tick-budget-event', observed);
      return same(observed, expectedJudge) ? { ok: true } : { ok: false, reason: 'judge-progress', diff: JSON.stringify(observed) };
    },
  },
];
