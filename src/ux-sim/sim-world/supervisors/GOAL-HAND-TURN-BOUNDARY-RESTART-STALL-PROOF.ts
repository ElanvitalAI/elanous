import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import type { HandView } from '../../../kit/hand-stall/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { WorkerWatchDeps } from '../../../loop-agent/v3/worker-watch-kind.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { createSeatStopDriver } from '../../../tui/seat-stop-port.js';
import { planGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-13T10:00:00+09:00');
const atMin = (m: number): number => T0 + m * 60_000;

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

  const root = mkdtempSync(join(ctx.universeRoot, 'rd-relaunch-proof-'));
  const card = loadCard('run-doctor');
  // The worker registry is an external input; this scene has no registered workers.
  const unexpectedWorkerAction = async () => { throw new Error('unexpected worker action'); };
  const workerWatch: WorkerWatchDeps = {
    census: async now => buildWorkerCensus({ hands: [], registry: [], discovery: null, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now }),
    doors: { restart: unexpectedWorkerAction, stop: unexpectedWorkerAction, card: unexpectedWorkerAction },
  };
  const tick = (body: AgentBody, ports: AgentPorts, now: Date) => supervisorTick(card, body, ports, now, undefined, undefined, undefined, workerWatch);
  const memory = fileAgentMemory(root, card.id, card.supervisor);

  const w = {
    views: [] as HandView[],
    relaunchEvents: [] as Array<{ seat?: string; sessionId?: string; pid?: number; atMs: number; eventId?: string; outcome?: string }>,
    desiredSha: 'sha-1004',
    cards: [] as Array<{ key: string; to: string; body: string }>,
    ledger: [] as HandStallRow[],
    restarts: [] as string[],
    forceAborts: 0,
  };

  const deps: RunDoctorDeps = {
    redGates: () => [],
    greens: () => new Map(),
    failedRuns: () => [],
    hosts: () => ['h1'],
    inflight: () => false,
    diagnoses: () => [],
    writeDiagnosis: () => {},
    recordRunVisit: () => {},
    retries: () => [],
    retry: () => ({ ok: false, line: 'none' }),
    recordRetry: () => {},
    continueHand: async () => ({ ok: true, line: 'sent' }),
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => w.views,
      recheck: async () => ({ ok: true, why: 'ok' }),
      approve: async () => ({ ok: true, line: 'ok' }),
      post: (key, to, body) => {
        if (w.cards.some(c => c.key === key)) return null;
        w.cards.push({ key, to, body });
        return 100 + w.cards.length;
      },
      record: row => { w.ledger.push(row); },
      recordKpi: () => ({ ok: true, line: 'kpi' }),
    },
    elan: {
      unobserved: async () => [],
      signatures: () => readScreenSignatures(),
      restart: async (seat) => {
        w.restarts.push(seat);
        return { ok: true, line: 'migrate · seat-control migrate 수락(같은 세션)' };
      },
      release: (seat, cell) => ({ ok: true, line: `${seat}:${cell}` }),
      quarantine: () => true,
      build: () => w.desiredSha,
      relaunchEvents: () => w.relaunchEvents,
      account: () => {},
    },
  };

  const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
  const body = createBody({ stateRoot: root, card }, deps);

  // C1 + E1: 4 hands with ps etime 4d19h, but seat-control-relaunch events 10 min ago (07:19..10:50, now = 11:00 = T0 + 60m)
  const seats = ['HAND-02', 'HAND-04', 'HAND-05', 'HAND-06'] as const;
  w.views = seats.map((seat, i) => ({
    seat,
    address: `h1:w1:p${i + 1}`,
    host: 'h1',
    pid: 4000 + i,
    sessionId: `sess-${seat}`,
    etime: '4-19:00:00',
    status: { state: 'IDLE', since: atMin(50) },
    activity: 'idle',
    lastOutputAtMs: atMin(50),
    screen: '⟳ 재기동 필요\n› ',
  }));
  w.relaunchEvents = [
    { seat: 'HAND-02', sessionId: 'sess-HAND-02', pid: 4000, atMs: atMin(-161), eventId: 'ev-1', outcome: 'success' },
    { seat: 'HAND-02', sessionId: 'sess-HAND-02', pid: 4000, atMs: atMin(50), eventId: 'ev-2', outcome: 'success' },
    { seat: 'HAND-04', sessionId: 'sess-HAND-04', pid: 4001, atMs: atMin(50), eventId: 'ev-3', outcome: 'success' },
    { seat: 'HAND-05', sessionId: 'sess-HAND-05', pid: 4002, atMs: atMin(50), eventId: 'ev-4', outcome: 'success' },
    { seat: 'HAND-06', sessionId: 'sess-HAND-06', pid: 4003, atMs: atMin(50), eventId: 'ev-5', outcome: 'success' },
  ];

  const rFresh = (await tick(body, ports, new Date(atMin(60)))).report;
  if (w.restarts.length !== 0 || rFresh.acted.some(a => a.startsWith('restart-hand:'))) {
    return fail('C1-E1-fresh-relaunch-restarted', { restarts: w.restarts, acted: rFresh.acted });
  }

  // Guardian also ages hand TUIs from seat-control-relaunch (never stale-by-age when relaunch was 10m ago despite etime 4d19h)
  const gView: GuardianView = {
    now: new Date(atMin(60)),
    probes: [{ host: 'h1', reachable: true, load1: 1, ncpu: 8 }],
    procs: new Map([['h1', seats.map((_s, i) => ({ pid: 4000 + i, ppid: 1, pgid: 4000 + i, ageMs: (4 * 24 + 19) * 3_600_000, cpu: 1, command: 'bun elanous.mjs' }))]]),
    registry: new Map(),
    ready: { total: 0, p0: 0 },
    hands: seats.map((seat, i) => ({ pid: 4000 + i, seat, host: 'h1', state: 'idle' as const, idleMs: 600_000 })),
    relaunchEvents: w.relaunchEvents,
    handRelaunchFreshMin: Number(card.policies?.hand_relaunch_fresh_min),
  };
  const gPlan = planGuardian(gView);
  if (gPlan.staleByAgeHands?.length) {
    return fail('C1-guardian-stale-by-age', gPlan.staleByAgeHands);
  }

  // C2 + U1: desired sha changes twice within 1h (10:04 and 10:36) on hands outside fresh relaunch window -> at most 1 migrate per hand + ledger rows for skipped migrates
  const root2 = mkdtempSync(join(ctx.universeRoot, 'rd-batch-proof-'));
  const memory2 = fileAgentMemory(root2, card.id, card.supervisor);
  const ports2: AgentPorts = { memory: memory2, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
  w.restarts = [];
  w.ledger = [];
  w.cards = [];
  w.relaunchEvents = []; // outside fresh relaunch window
  w.desiredSha = 'sha-1004';
  w.views = seats.map((seat, i) => ({
    seat,
    address: `h1:w1:p${i + 1}`,
    host: 'h1',
    pid: 5000 + i,
    sessionId: `sess2-${seat}`,
    etime: '4-19:00:00',
    status: { state: 'IDLE', since: atMin(0) },
    activity: 'idle',
    lastOutputAtMs: atMin(0),
    screen: '⟳ 재기동 필요\n› ',
  }));
  const body2 = createBody({ stateRoot: root2, card }, deps);
  // Changes: tests only — verify existing per-seat migration and skipped-ledger behavior without changing product code.
  const countsBySeat = (values: readonly string[]) => Object.fromEntries(seats.map(seat => [seat, values.filter(value => value === seat).length]));
  const exactlyOnePerSeat = (values: readonly string[]) => values.length === seats.length && seats.every(seat => values.filter(value => value === seat).length === 1);
  const initialBatch = await tick(body2, ports2, new Date(atMin(4))); // 10:04
  if (!exactlyOnePerSeat(w.restarts)) {
    return fail('C2-U1-1004-migrates-per-seat', { expected: 'one migrate per seat', observed: countsBySeat(w.restarts), restarts: w.restarts, report: initialBatch.report });
  }
  const restartsAfterFirst = w.restarts.length;
  w.desiredSha = 'sha-1036';
  await tick(body2, ports2, new Date(atMin(36))); // 10:36 (32m later < 60m policy)
  const skippedRows = w.ledger.filter(r => r.action === 'migrate-skipped');
  if (!exactlyOnePerSeat(w.restarts) || !exactlyOnePerSeat(skippedRows.map(r => r.seat))) {
    return fail('C2-U1-1036-per-seat', { expected: 'one migrate and one new skip per seat', observed: { migrates: countsBySeat(w.restarts), skips: countsBySeat(skippedRows.map(r => r.seat)) }, restarts: w.restarts, skippedRows });
  }
  if (restartsAfterFirst !== 4 || w.restarts.length !== 4 || skippedRows.length !== 4) {
    return fail('C2-U1-batched-migrate', { restartsAfterFirst, totalRestarts: w.restarts.length, skippedRows });
  }
  const policyMinInterval = card.policies?.migrate_min_interval_min;
  if (typeof policyMinInterval !== 'number' || !skippedRows.every(r => r.minIntervalMin === policyMinInterval)) {
    return fail('C2-policy-value-in-ledger', { policyMinInterval, skippedRows });
  }
  // Repeated interval-blocked observation with the same hand, desiredSha, and lastMigrateAt must also write its own migrate-skipped row.
  await tick(body2, ports2, new Date(atMin(45))); // 10:45 (same desiredSha='sha-1036', 41m < 60m policy)
  const skippedRowsAfterRepeat = w.ledger.filter(r => r.action === 'migrate-skipped');
  const repeatSkippedRows = skippedRowsAfterRepeat.slice(skippedRows.length);
  if (!exactlyOnePerSeat(w.restarts) || !exactlyOnePerSeat(repeatSkippedRows.map(r => r.seat))) {
    return fail('C2-U1-1045-per-seat', { expected: 'one migrate and one new skip per seat', observed: { migrates: countsBySeat(w.restarts), newSkips: countsBySeat(repeatSkippedRows.map(r => r.seat)) }, restarts: w.restarts, repeatSkippedRows });
  }
  if (w.restarts.length !== 4 || skippedRowsAfterRepeat.length !== 8) {
    return fail('C2-U1-repeated-migrate-skipped', { totalRestarts: w.restarts.length, skippedRowsAfterRepeat });
  }

  // E2: turn-held source=queue keeps boundary away past policy deadline -> one deadline card to RUN-DOCTOR, never a force abort
  const driver = createSeatStopDriver({
    control: {
      request: async () => 'waiting',
      turnEnded: async () => {},
    },
    busy: () => true,
  });
  await driver.request({ requestId: 'mig-e2', mode: 'migrate', targetSeat: 'HAND-02' }, 'sess-e2');
  const deadlineMin = Number(card.policies?.turn_boundary_deadline_min);
  const held1 = driver.recordTurnHeld?.('queue', atMin(10), atMin(10), deadlineMin);
  const held2 = driver.recordTurnHeld?.('queue', atMin(10 + deadlineMin + 2), atMin(10), deadlineMin);
  const held3 = driver.recordTurnHeld?.('queue', atMin(10 + deadlineMin + 5), atMin(10), deadlineMin);
  if (!held2?.deadlineExceeded || held1?.deadlineExceeded || held2?.forceAbort || !held2?.emitDeadlineCard || held3?.emitDeadlineCard) {
    return fail('E2-driver-turn-held', { held1, held2, held3 });
  }

  w.views = [{
    seat: 'HAND-02',
    address: 'h1:w1:p1',
    host: 'h1',
    status: { state: 'WORKING', since: atMin(0) },
    activity: 'working',
    lastOutputAtMs: atMin(10),
    turnHeldSource: 'queue',
    turnHeldSinceMs: atMin(10),
  }];
  await tick(body2, ports2, new Date(atMin(10 + deadlineMin + 2)));
  await tick(body2, ports2, new Date(atMin(10 + deadlineMin + 5)));
  const rdDeadlineCards = w.cards.filter(c => c.to === 'RUN-DOCTOR' && c.key.includes('turn-boundary'));
  if (rdDeadlineCards.length !== 1 || w.forceAborts !== 0) {
    return fail('E2-run-doctor-deadline-card', { rdDeadlineCards, forceAborts: w.forceAborts });
  }

  ctx.recorder.event('hand-turn-boundary-restart-stall', {
    freshRelaunchRestarts: 0,
    batchedMigrates: w.restarts.length,
    skippedLedgerRows: skippedRows.length,
    deadlineCards: rdDeadlineCards.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-HAND-TURN-BOUNDARY-RESTART-STALL-PROOF',
  title: 'Hands age from last seat-control-relaunch, batch migrates per min-interval, and card turn-held queue deadlines',
  run,
}];
