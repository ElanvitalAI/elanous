// LOOP-V4-WAVE2-JUDGE-BUTLER — exercise the listed tick and read its persisted observations.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cardsDir, loadCards } from '../../../judge-butler/cards.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import type { ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { loadIncidentPolicy, raise, readIncidents } from '../../../kit/incident/index.js';
import { readLoopThreads, stallIncident, stalledLoopAgents, threadBacklog, type ThreadStat } from '../../../kit/loop-threads/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const DEFS = join(cardsDir(), '..');
const T0 = Date.parse('2026-12-08T00:00:00.000Z');

async function tick(stateRoot: string, seed: number) {
  const home = butlerHome(stateRoot);
  mkdirSync(home, { recursive: true });
  // Previous dispatch is an external input to the tick. Its queue has exceeded the lag target.
  writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ executed: 2, queued: 1, oldestQueueAgeMin: 30 }));
  const compiled = lintAgentDir(cardsDir(), { triggersDir: join(DEFS, '..', 'triggers') }).compiled;
  if (!compiled) throw new Error('Cannot compile judge-butler');
  let now = T0;
  const head = 'a'.repeat(40);
  const cell: CellIn = { id: 'TC-1', title: 'Verify repair', status: 'yellow', owner: 'SIM-H-01', evidence: '#44255 merged',
    doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' };
  const facts = new Map<number, PrFacts>([[44255, {
    pr: 44255, merged: true, landedHead: head, files: ['src/repair.ts', 'src/repair.test.ts'], securityFindings: [],
    binding: { declared: ['TC-1'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    receipt: { head, dir: 'PREGATE-GREEN/44255-aaaaaaaaaaaa-simhost', focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 },
  }]]);
  let current = cell;
  const history: Array<{ at: string; field: string; from: string; to: string }> = [];
  const ports: ButlerPorts = {
    memory: fileMemory(stateRoot), merged: new Set([44255]), clockMs: () => now,
    readCell: id => id === current.id ? current : null, freshFacts: () => facts,
    sign(id, evidence, expected, attribution) {
      if (id !== current.id || current.status !== expected.status) throw new Error('Stale sign');
      history.push({ at: new Date(now).toISOString(), field: 'status', from: current.status, to: 'green' });
      current = { ...current, status: 'green', evidence, updatedBy: attribution.decidedBy };
    },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => {
      // Keep arbitrary SimKit seeds inside the same five latency cases.
      now += (1 + Math.abs(seed - 1) % 5) * 1000;
      return { trusted: true, policyVersion: 'sim', requirements: [{ id: 'R1', classification: 'must', fulfilled: true,
        evidenceIds: [input.evidence[0]!.id], reason: 'Focused tests passed' }] };
    },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const io: JudgeButlerTickIo = {
    nowMs: () => now, processStartMs: () => T0, early: () => compiled.policies as Record<string, number>,
    compiled: () => compiled, lock: () => ({ held: false, release() {} }),
    liveContext: date => ({
      stateRoot, ports, close() {}, inbox: null!, store: null!,
      view: { now: date, version: '0.4.16', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] },
    }),
    cards: () => loadCards(), voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null,
    inboxPass: async () => {
      now += 1000;
      return { read: 1, answered: 1, seen: 1, bus: [], failed: [], busRead: 0, busAcked: [],
        hands: { open: 0, resolved: [], escalated: [], failed: [] },
        fold: { run: 'sim', scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 } };
    },
    beat: () => {}, liveWaitCells: async () => 0, journalRollup: async () => {}, checklistHistory: () => history, l0: () => 'OP',
  };
  await judgeButlerTickWith(io)({ stateRoot });
  const report = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
  return { report, elapsed: (now - T0) / 1000, status: current.status };
}

async function verify(ctx: SimWorldScenarioContext, watch: boolean): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, 'butler-v4');
  try {
    const decl = readLoopThreads('judge-butler', DEFS);
    if (!decl || decl.incidentOwner !== 'RUN-DOCTOR' || decl.backlogTicks !== 3 || decl.stallAfterMin !== 15
      || decl.threads.map(t => t.id + ':' + t.mode).join() !== 'classify:in-tick,calibrate:trigger,voice:in-tick'
      || decl.threads[1]?.trigger !== 'judge-butler') return { ok: false, reason: 'Unexpected butler thread declaration', diff: JSON.stringify(decl) };
    const { report, elapsed, status } = await tick(stateRoot, ctx.seed);
    const stats: ThreadStat[] = report.threads ?? [];
    const rows = stats.map(t => [t.id, t.usedSec, t.budgetSec, t.done, t.deferred]);
    const actual = { elapsed, status, rows, budget: report.budget, kpi: report.kpi };
    ctx.recorder.event('butler-kpi', actual);
    if (status !== 'green' || report.signed?.join() !== 'TC-1' || report.kpi?.greensLastHour !== 1
      || report.partial || elapsed < 2 || elapsed > 50 || report.kpi.judgeQueueMedianWaitMin !== 0 || report.budget?.tickSec !== elapsed || report.budget.measuredTo !== 'journal-rollup'
      || JSON.stringify(rows) !== JSON.stringify([['classify', [1, 2, 3, 4, 5][Math.abs(ctx.seed - 1) % 5], 30, 1, 0], ['calibrate', null, 90, 2, 1], ['voice', 1, 20, 1, 0]])) {
      return { ok: false, reason: 'Tick exceeded its budget or lost thread KPIs', diff: JSON.stringify(actual) };
    }
    if (watch) {
      const { policy } = loadIncidentPolicy();
      if (!policy) throw new Error('Missing incident policy');
      const io = { stateRoot, policy };
      // A one-cell run half an hour later renews the state file; the full round still ended at T0.
      const stateFile = join(butlerHome(stateRoot), 'state.json');
      let state: object = {};
      try { state = JSON.parse(readFileSync(stateFile, 'utf8')) as object; } catch { /* no state yet */ }
      writeFileSync(stateFile, JSON.stringify({ ...state, lastTickAt: new Date(T0 + 30 * 60_000).toISOString() }));
      const counts = [39, 41, 50].map(minutes => {
        const now = new Date(T0 + minutes * 60_000);
        const stalls = stalledLoopAgents(stateRoot, DEFS, now.getTime());
        for (const stall of stalls) raise(io, { ...stallIncident(stall), by: 'RUN-DOCTOR' }, now);
        return stalls.length;
      });
      const incidents = readIncidents(io).map(i => [i.key, i.owner, i.meta.severity]);
      ctx.recorder.event('butler-v4', { counts, incidents });
      if (counts.join() !== '0,1,1' || JSON.stringify(incidents) !== '[["loop-stalled:judge-butler","OP","P1"]]') {
        return { ok: false, reason: 'Expected a single merged stall incident', diff: JSON.stringify({ counts, incidents }) };
      }
    } else {
      const backlog = threadBacklog('judge-butler', decl, stats, { calibrate: 2 });
      if (backlog.incidents.length !== 1 || backlog.incidents[0]?.key !== 'loop-thread-backlog:judge-butler:calibrate') {
        return { ok: false, reason: 'Scale queue lag was not reported', diff: JSON.stringify(backlog) };
      }
    }
    return { ok: true };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LOOP-V4-WAVE2-BUTLER-V4', title: 'Butler tick budget and one RUN-DOCTOR stall incident', run: ctx => verify(ctx, true) },
  { id: 'LOOP-V4-WAVE2-BUTLER-KPI', title: 'Butler tick publishes thread timings, throughput and backlog', run: ctx => verify(ctx, false) },
];
