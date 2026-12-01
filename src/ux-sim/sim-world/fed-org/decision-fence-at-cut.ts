// SIM-WORLD fed-org · DECISION-FENCE-AT-CUT (0.4.5 P1):
// Memory-barrier decision fence at release cut:
//   - Monotonic decision epoch (real DecisionLedger.decide + advanceDecisionEpoch)
//   - 4 seats, 1 unconfirmed -> 1 cut warning card (real tickRelease cut node on graph engine; checkDecisionFenceAtCut on legacy)
//   - Missing seat confirms -> cut fence passes cleanly
//   - Failure path 1: concurrent confirm + cut injection -> linearizable (warning when unconfirmed, pass when all confirmed)
//   - Failure path 2: board/epoch switch + stale directive injection -> 0 actions executed on stale directives
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import {
  advanceDecisionEpoch,
  checkDecisionFenceAtCut,
  confirmDecisionEpoch,
  executeWithDecisionFence,
  readDecisionFence,
} from '../../../kit/decision-fence/index.js';
import { createRun, loadRun, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import type { ConditionProbes } from '../../../loops/trigger-conditions.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export interface DecisionFenceSimReport {
  readonly engine: 'legacy' | 'graph';
  readonly seed: number;
  readonly slots: number;
  readonly epochsObserved: readonly number[];
  readonly missingSeat: string;
  readonly cutWarningCards: number;
  readonly cutPassedAfterConfirm: boolean;
  readonly concurrentLinearizable: boolean;
  readonly concurrentOutcome: 'warned-then-passed' | 'passed-immediately';
  readonly switchEpoch: number;
  readonly staleInjected: number;
  readonly staleActed: number;
  readonly staleRejected: number;
  readonly freshActed: number;
  readonly ok: boolean;
}

const makeProbes = (now: () => Date): ConditionProbes => ({
  now,
  watch: async () => null,
  mtimeMs: () => null,
  readJson: () => null,
  readLines: () => [],
  cells: async () => [],
  idleSeats: async () => [],
  landedCount: async () => 0,
  handsUpCount: async () => 0,
  publishedVersions: async () => [],
  installedVersion: async () => null,
});

export async function runDecisionFenceAtCutSim(opts: {
  readonly root: string;
  readonly seed: number;
  readonly engine: 'legacy' | 'graph';
  readonly random: () => number;
}): Promise<DecisionFenceSimReport> {
  const stateRoot = join(opts.root, `decision-fence-${opts.engine}-${opts.seed}`);
  mkdirSync(stateRoot, { recursive: true });
  const baseMs = Date.UTC(2026, 11, 1, 9, 0, 0);
  let offsetMin = 0;
  const clock = (): Date => new Date(baseMs + offsetMin * 60_000);

  const seats = ['WK-01', 'WK-02', 'WK-03', 'WK-04'] as const;
  const missingIdx = Math.floor(opts.random() * seats.length);
  const missingSeat = seats[missingIdx]!;
  const confirmedFirst = seats.filter((_, idx) => idx !== missingIdx);

  // 1) Monotonic decision epoch via real DecisionLedger.decide()
  const ledger = new DecisionLedger({
    stateDir: stateRoot,
    now: clock,
    resolveVersion: () => ({ released: '0.4.4', dev: '0.4.5-dev.0', codename: null }),
    postDecisionNotice: () => 1,
  });
  const e0 = readDecisionFence(stateRoot, clock).epoch;
  const d1 = ledger.raise({
    title: `Release cut policy #1 (seed ${opts.seed})`,
    category: 'publish',
    scqa: { s: 'cut preparing', c: 'need epoch 1', a: 'confirm fence' },
    options: [
      { key: 'a', label: 'Proceed', consequence: 'cut allowed after fence' },
      { key: 'b', label: 'Hold', consequence: 'defer cut' },
    ],
    recommendation: { option: 'a', why: 'all seats must ack epoch' },
    raisedBy: { agent: 'REL' },
  });
  offsetMin += 1;
  ledger.decide(d1.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'epoch-1');
  const e1 = readDecisionFence(stateRoot, clock).epoch;

  const d2 = ledger.raise({
    title: `Release cut policy #2 (seed ${opts.seed})`,
    category: 'publish',
    scqa: { s: 'pre-cut update', c: 'need epoch 2', a: 'confirm fence' },
    options: [
      { key: 'a', label: 'Lock cut', consequence: 'freeze scope at epoch 2' },
      { key: 'b', label: 'Hold', consequence: 'defer freeze' },
    ],
    recommendation: { option: 'a', why: 'monotonic epoch check' },
    raisedBy: { agent: 'REL' },
  });
  offsetMin += 1;
  ledger.decide(d2.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'sim' }, 'epoch-2');
  const e2 = readDecisionFence(stateRoot, clock).epoch;

  // 2) Confirm 3 of 4 seats on epoch e2 (1 seat missing)
  offsetMin += 1;
  for (const seat of confirmedFirst) {
    confirmDecisionEpoch(stateRoot, seat, e2, { at: clock().toISOString(), via: 'sim-ack' });
  }

  let cutWarningCards = 0;
  let cutPassedAfterConfirm = false;

  if (opts.engine === 'legacy') {
    const before = checkDecisionFenceAtCut(stateRoot, seats, { version: '0.4.5', now: clock });
    if (!before.ok && before.warningCard && before.unconfirmed.length === 1 && before.unconfirmed[0]!.seat === missingSeat) {
      cutWarningCards = 1;
    }
    // Missing seat confirms epoch e2 -> cut passes
    offsetMin += 1;
    confirmDecisionEpoch(stateRoot, missingSeat, e2, { at: clock().toISOString(), via: 'sim-ack' });
    const after = checkDecisionFenceAtCut(stateRoot, seats, { version: '0.4.5', now: clock });
    cutPassedAfterConfirm = after.ok && after.warningCard === null && after.confirmed.length === seats.length;
  } else {
    // graph engine: drive the REAL release-graph-exec `cut` node with `deps.checkDecisionFence`
    const ver = '0.4.5';
    const relClock = {
      rehearsalAt: new Date(baseMs - 60 * 60_000).toISOString(),
      cutAt: new Date(baseMs).toISOString(),
      publishAt: new Date(baseMs + 120 * 60_000).toISOString(),
    };
    createRun(stateRoot, {
      version: ver,
      quick: true,
      clock: relClock,
      notesFile: join(stateRoot, 'notes.md'),
      prepDir: join(stateRoot, 'prep'),
      profile: 'quick-surgery',
    }, clock());

    const cards: Array<{ to: string; body: string }> = [];
    const startedSteps: string[] = [];
    let nextPid = 9000;
    const deps: ExecDeps = {
      stateRoot,
      now: clock,
      mode: () => 'live',
      probes: makeProbes(clock),
      detect: async () => null,
      start: (step) => { startedSteps.push(step.id); return ++nextPid; },
      alive: () => true,
      post: (to, _kind, body) => { cards.push({ to, body }); return `mail-${cards.length}`; },
      readNextNotes: () => '## What you get\n- Decision fence verified\n',
      checkDecisionFence: (version) => checkDecisionFenceAtCut(stateRoot, seats, { version, now: clock }),
    };

    // Tick 1: 1 seat unconfirmed -> cut held + exactly 1 cut warning card emitted
    const t1 = await tickRelease(ver, deps);
    const fenceCards1 = cards.filter((c) => c.body.includes('[컷 결정 펜스 경고'));
    // Tick 2 (same epoch, still unconfirmed): deduped -> still exactly 1 warning card, cut still pending
    offsetMin += 1;
    await tickRelease(ver, deps);
    const fenceCards2 = cards.filter((c) => c.body.includes('[컷 결정 펜스 경고'));
    cutWarningCards = fenceCards2.length;
    const heldAtCut = loadRun(stateRoot, ver)?.steps.cut?.status === 'pending' && !startedSteps.includes('cut') && fenceCards1.length === 1;

    // Missing seat confirms epoch e2 -> Tick 3 passes fence and starts cut
    offsetMin += 1;
    confirmDecisionEpoch(stateRoot, missingSeat, e2, { at: clock().toISOString(), via: 'sim-ack' });
    const t3 = await tickRelease(ver, deps);
    const passedEvent = t3.events.some((ev) => ev.kind === 'decision-fence-pass' && ev.step === 'cut');
    const warnedOnT1 = t1.events.some((ev) => ev.kind === 'decision-fence' && ev.ok === false);
    cutPassedAfterConfirm = heldAtCut && warnedOnT1 && passedEvent && startedSteps.includes('cut');
  }

  // 3) Failure path 1: concurrent confirm + cut check under a new epoch (must linearize cleanly)
  offsetMin += 1;
  const e3 = advanceDecisionEpoch(stateRoot, { decisionId: `cut-race-${opts.seed}`, title: 'Concurrent confirm vs cut', at: clock().toISOString() }).epoch;
  for (const seat of confirmedFirst) {
    confirmDecisionEpoch(stateRoot, seat, e3, { at: clock().toISOString(), via: 'sim-ack' });
  }
  const [raceVerdict, raceConfirm] = await Promise.all([
    Promise.resolve().then(() => checkDecisionFenceAtCut(stateRoot, seats, { version: '0.4.5', now: clock })),
    Promise.resolve().then(() => confirmDecisionEpoch(stateRoot, missingSeat, e3, { at: clock().toISOString(), via: 'sim-race' })),
  ]);
  let concurrentLinearizable = false;
  let concurrentOutcome: 'warned-then-passed' | 'passed-immediately' = 'warned-then-passed';
  if (raceVerdict.ok) {
    concurrentOutcome = 'passed-immediately';
    concurrentLinearizable = raceVerdict.confirmed.length === seats.length && raceVerdict.warningCard === null && raceConfirm.upToDate;
  } else {
    concurrentOutcome = 'warned-then-passed';
    const afterRace = checkDecisionFenceAtCut(stateRoot, seats, { version: '0.4.5', now: clock });
    concurrentLinearizable = raceVerdict.warningCard !== null && raceVerdict.unconfirmed.length === 1 && afterRace.ok;
  }

  // 4) Failure path 2: board/epoch switch + stale directive injection -> 0 actions executed on stale directives
  offsetMin += 1;
  const switchEpoch = advanceDecisionEpoch(stateRoot, { decisionId: `board-switch-${opts.seed}`, title: 'Switch to next board', at: clock().toISOString() }).epoch;
  let staleActed = 0;
  let staleRejected = 0;
  for (const seat of seats) {
    const res = executeWithDecisionFence(stateRoot, { seat, directiveEpoch: e3, now: clock }, () => {
      staleActed++;
      return 'should-not-run';
    });
    if (!res.acted && res.check.reason === 'stale-directive') staleRejected++;
  }
  // Confirm current epoch and verify a fresh directive DOES execute cleanly
  confirmDecisionEpoch(stateRoot, seats[0], switchEpoch, { at: clock().toISOString(), via: 'sim-fresh' });
  let freshActed = 0;
  const freshRes = executeWithDecisionFence(stateRoot, { seat: seats[0], directiveEpoch: switchEpoch, now: clock }, () => {
    freshActed++;
    return 'executed';
  });

  const epochsObserved = [e0, e1, e2, e3, switchEpoch];
  const monotonic = epochsObserved.every((v, idx) => idx === 0 || v > epochsObserved[idx - 1]!);
  const ok = monotonic
    && cutWarningCards === 1
    && cutPassedAfterConfirm
    && concurrentLinearizable
    && staleActed === 0
    && staleRejected === seats.length
    && freshRes.acted
    && freshActed === 1;

  return {
    engine: opts.engine,
    seed: opts.seed,
    slots: seats.length,
    epochsObserved,
    missingSeat,
    cutWarningCards,
    cutPassedAfterConfirm,
    concurrentLinearizable,
    concurrentOutcome,
    switchEpoch,
    staleInjected: seats.length,
    staleActed,
    staleRejected,
    freshActed,
    ok,
  };
}

const scenario: SimWorldScenario = {
  id: 'FED-DECISION-FENCE-AT-CUT',
  title: 'DECISION-FENCE-AT-CUT: monotonic decision epoch, 4 seats with 1 unconfirmed -> 1 cut warning card, confirm -> pass, concurrent confirm+cut linearizable, stale directives after switch -> 0 acted',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const engine = ctx.engine === 'graph' ? 'graph' : 'legacy';
    const report = await runDecisionFenceAtCutSim({ root: ctx.universeRoot, seed: ctx.seed, engine, random: ctx.random });
    ctx.recorder.event('fed.decision-fence-at-cut', { ...report });
    if (!report.ok) {
      return { ok: false, reason: 'decision-fence-at-cut invariant failed', diff: JSON.stringify(report) };
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
