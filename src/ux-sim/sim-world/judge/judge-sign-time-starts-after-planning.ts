// The round after a cut one has a short time to sign. Planning alone takes longer than that, so the time must start when planning has ended.
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { butlerHome } from '../../../judge-butler/memory.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import type { SimWorldScenario } from '../types.js';

const second = 1_000;
const start = Date.parse('2026-12-27T00:00:00Z');

// Exercise the production runner on both sides of a real watchdog cut. The child
// stalls at the external summary reader, after the runner has entered the body.
async function runnerRound(root: string, cut: boolean) {
  const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
  for (let i = 1; i <= 8; i++) {
    const id = `RUNNER-${i}`, pr = 45000 + i, head = i.toString(16).padStart(40, '0');
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
    facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
  }
  let clock = start, planEnd = start, lastSign = start, planned = false;
  const ports: ButlerPorts = {
    memory: fileMemory(root), merged: new Set(facts.keys()), readCell: id => cells.get(id) ?? null, clockMs: () => clock,
    simSummaries: () => {
      if (cut) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20_000);
      if (!planned) { planned = true; clock += 285 * second; planEnd = clock; }
      return [];
    },
    prSimSummaries: () => [], freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    sign(id, evidence, _expected, attribution) { lastSign = clock; cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => { clock += 30 * second; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'ok' })) }; },
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
  };
  const policies = { tick_progress_interval_sec: 1, tick_wall_budget_sec: cut ? 1 : 1005, tick_recovery_sign_max_sec: 120, tick_finish_reserve_sec: cut ? 0 : 60, tick_report_reserve_sec: cut ? 0 : 45, tick_sign_min_sec: 600 };
  const io: JudgeButlerTickIo = {
    nowMs: () => clock, processStartMs: () => start, early: () => policies,
    compiled: () => ({ policies, kpis: [] }) as never, lock: () => ({ held: false, release() {} }) as never,
    liveContext: now => ({ view: { now, version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports, stateRoot: root, close() {} }) as never,
    cards: () => undefined as never, voiceLlm: () => null, phaseBegin: () => null, recovery: () => null,
    smart: async () => null, inboxPass: async () => null as never, beat() {}, liveWaitCells: async () => null,
    journalRollup: async () => {}, l0: () => 'OP',
  };
  const result = await judgeButlerTickWith(io)({ stateRoot: root });
  return { report: result.summary as { prevKilled?: { phase: string }; signed: string[]; budget: { signLeftSec: number } }, planned, signedForSec: (lastSign - planEnd) / second };
}

if (import.meta.main && process.argv[2] === '--cut-sign-round') {
  await runnerRound(process.argv[3]!, true);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-SIGN-TIME-STARTS-AFTER-PLANNING',
  title: 'The time for signing starts when planning has ended, also in the round after a cut one',
  async run(ctx) {
    async function round(name: string, roomSec: number, recovery: boolean) {
      const cells = new Map<string, CellIn>(), facts = new Map<number, PrFacts>();
      for (let i = 1; i <= 8; i++) {
        const id = `TIME-${i}`, pr = 43000 + i, head = i.toString(16).padStart(40, '0');
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head' });
        facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
      }
      let clock = start, planned = false, planEnd = start, lastSign = start;
      const memory = fileMemory(join(ctx.universeRoot, name));
      const ports: ButlerPorts = {
        memory, merged: new Set(facts.keys()), readCell: id => cells.get(id) ?? null, clockMs: () => clock,
        // Planning reads the past scene runs once: 285 synthetic seconds.
        simSummaries: () => { if (!planned) { planned = true; clock += 285 * second; planEnd = clock; } return []; },
        prSimSummaries: () => [],
        freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
        sign(id, evidence, _expected, attribution) { lastSign = clock; cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => { clock += 30 * second; return { trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'ok' })) }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const latestMs = start + roomSec * second;
      // The recovery time of the round (120 s) counted from the start of the body, as the runner hands it over.
      const view: ButlerView = { now: new Date(start), version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: Math.min(latestMs, start + 120 * second), workDeadlineMs: latestMs + 45 * second, reportDeadlineMs: latestMs + 105 * second,
        ...(recovery ? { signRecovery: { windowMs: 120 * second, latestMs } } : {}) };
      const result = await runTick(view, ports);
      return { planned, signed: result.signed.length, deferred: result.budget?.deferredSigns ?? 0, left: result.budget?.signLeftSec ?? null, signedForSec: (lastSign - planEnd) / second, pastLatest: lastSign > latestMs + 30 * second, reasons: result.notSigned };
    }
    // facts.submit uses the shipped ordering function and its live 20-second limit.
    // 353 individual local reads would cost 353 seconds without that limit.
    async function ordering() {
      let clock = start;
      const waiting: CellIn[] = Array.from({ length: 353 }, (_, i) => ({ id: `WAIT-${i}`, title: `WAIT-${i}`, status: 'yellow', owner: 'SIM', evidence: `#${50000 + i} merged`, doneCriterion: 'done' }));
      const all = waiting.map((_, i) => 50000 + i);
      const asked: number[] = [];
      let handed: readonly number[] = [];
      const sources = { merged: new Set(all), landedHead: (pr: number) => { asked.push(pr); clock += second; return 'a'.repeat(40); }, receipt: () => null };
      const enqueueFacts = orderedFactsRead({ cells: waiting, pending: new Set(all), due: new Set(), stateRoot: ctx.universeRoot, sources: sources as never,
        orderMs: 20 * second, now: () => clock, batch: () => ({ open: () => ({ sources }) }) as never,
        handOff: jobs => { handed = jobs; return { wanted: jobs.length }; } });
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, 'ordering')), merged: new Set(all), readCell: () => null,
        freshFacts: () => new Map(), sign: () => { throw new Error('no cells ready'); }, clockMs: () => clock, enqueueFacts,
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const deadline = start + 100 * second;
      const result = await runTick({ now: new Date(start), version: '0.4.7', cells: [], factsWaiting: waiting, prFacts: new Map(), holds: [], blocks: [], hands: [],
        signDeadlineMs: deadline - 60 * second, workDeadlineMs: deadline - 45 * second, reportDeadlineMs: deadline }, ports);
      return { asked: asked.length, elapsed: (clock - start) / second, handed: handed.length, unique: new Set(handed).size,
        missing: all.filter(pr => !handed.includes(pr)), report: result.budget?.afterSign, beforeDeadline: clock < deadline };
    }
    async function unready(name: string, roomSec: number) {
      const cell: CellIn = { id: 'NOT-READY', title: 'NOT-READY', status: 'yellow', owner: 'SIM', evidence: '#44001 merged', doneCriterion: 'done' };
      const facts = new Map<number, PrFacts>([[44001, { pr: 44001, merged: true, landedHead: 'a'.repeat(40), receipt: null, files: ['src/change.ts'], securityFindings: [], binding: { declared: ['NOT-READY'], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } }]]);
      let clock = start;
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set(facts.keys()), readCell: () => cell,
        freshFacts: () => facts, sign: () => { throw new Error('unready cell signed'); }, clockMs: () => clock,
        simSummaries: () => { clock = start + 285 * second; return []; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const latestMs = start + roomSec * second;
      const result = await runTick({ now: new Date(start), version: '0.4.7', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [],
        signDeadlineMs: start + 120 * second, workDeadlineMs: latestMs + 45 * second, reportDeadlineMs: latestMs + 105 * second,
        signRecovery: { windowMs: 120 * second, latestMs } }, ports);
      return { notSigned: result.notSigned, refused: result.signRefused, signed: result.signed };
    }
    const order = await ordering();
    const unreadyRoom = await unready('unready-room', 900), unreadyLate = await unready('unready-late', 200);
    const whole = await round('whole', 900, true);   // C1: the whole 120 s after planning
    const short = await round('short', 345, true);   // E1: the wall comes first, the report keeps its room
    const none = await round('none', 200, true);     // E2: planning went past the latest moment, nothing new starts
    const ok = whole.planned && whole.signedForSec === 120 && whole.left === 120 && whole.signed >= 4 && whole.signed < 8 && whole.deferred === 8 - whole.signed
      && short.signedForSec === 60 && short.left === 60 && short.signed >= 1 && short.signed < whole.signed && !short.pastLatest
      && none.left === 0 && none.signed === 0 && none.deferred === 8;
    if (whole.signedForSec !== 120 || short.signedForSec !== 60)
      return { ok: false, diff: `C1 expected signing for 120s and 60s after planning; observed ${JSON.stringify({ whole: whole.signedForSec, short: short.signedForSec })}` };
    const root = join(ctx.universeRoot, 'runner-after-cut');
    const killed = spawnSync(process.execPath, [import.meta.path, '--cut-sign-round', root], { encoding: 'utf8', timeout: 15000 });
    let cutReport: { killedBy?: string } = {};
    try { cutReport = JSON.parse(readFileSync(join(butlerHome(root), 'last-tick.json'), 'utf8')); } catch { /* reported below */ }
    if (killed.signal !== 'SIGKILL' || cutReport.killedBy !== 'wall-watchdog')
      return { ok: false, diff: `U1 expected watchdog SIGKILL in body; observed ${JSON.stringify({ signal: killed.signal, status: killed.status, stderr: killed.stderr, cutReport })}` };
    const afterCut = await runnerRound(root, false);
    ctx.recorder.event('judge.runner-after-cut', { signal: killed.signal, cutReport, afterCut });
    if (afterCut.report.prevKilled?.phase !== 'body' || !afterCut.planned || afterCut.report.budget.signLeftSec !== 120 || afterCut.signedForSec !== 120 || afterCut.report.signed.length !== 4)
      return { ok: false, diff: `C1 expected prior body cut and 4 signatures over 120s after 285s planning; observed ${JSON.stringify({ previousPhase: afterCut.report.prevKilled?.phase, planned: afterCut.planned, signLeftSec: afterCut.report.budget.signLeftSec ?? null, signedForSec: afterCut.signedForSec, signed: afterCut.report.signed.length })}` };
    ctx.recorder.event('judge.sign-time-after-planning', { whole, short, none });
    ctx.recorder.event('judge.order-and-unready', { order, unreadyRoom, unreadyLate });
    if (none.reasons.length !== 8 || none.reasons.some(row => row.why !== '틱 서명 예산 소진 — 다음 틱'))
      return { ok: false, diff: `E1 expected eight signing-budget deferrals in the report; observed ${JSON.stringify(none.reasons)}` };
    if (order.asked !== 20 || order.elapsed !== 20 || order.handed !== 353 || order.unique !== 353 || order.missing.length || !order.beforeDeadline || !order.report)
      return { ok: false, diff: `C2 expected 20 reads in 20s, all 353 landings handed on and report before deadline; observed ${JSON.stringify(order)}` };
    if (JSON.stringify(unreadyRoom) !== JSON.stringify(unreadyLate) || unreadyRoom.notSigned[0]?.why !== 'missing — #44001 same-head receipt (pregate --light on aaaaaaaaaaaa)' || unreadyRoom.signed.length)
      return { ok: false, diff: `E2 expected the same non-ready refusal with and without time; observed ${JSON.stringify({ unreadyRoom, unreadyLate })}` };
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ whole, short, none }) };
  },
}];
