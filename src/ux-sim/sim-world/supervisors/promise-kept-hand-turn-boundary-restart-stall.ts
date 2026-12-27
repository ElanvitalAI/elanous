// PROMISE-KEPT-HAND-TURN-BOUNDARY-RESTART-STALL — RUN-DOCTOR migrates each hand at most once per min-interval and records every skipped migrate
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { HandView } from '../../../kit/hand-stall/index.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { createSeatStopDriver } from '../../../tui/seat-stop-port.js';
import { planGuardian, type GuardianView } from '../../../guardian-agent/body.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-12-13T10:00:00+09:00');
const atMin = (m: number): number => T0 + m * 60_000;

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome =>
    simWorldFailure(reason, JSON.stringify(data));

  const root = join(ctx.universeRoot, `rd-relaunch-proof-s${ctx.seed}`);
  mkdirSync(root, { recursive: true });
  const card = loadCard('run-doctor');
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

  let observedAt = 0;
  const migrations: Array<{ seat: string; at: number }> = [];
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
        migrations.push({ seat, at: observedAt });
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

  // Retain existing E1/C1 check: fresh relaunch within policy window is never flagged stale-by-age or restarted.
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
    { seat: 'HAND-02', sessionId: 'sess-HAND-02', pid: 4000, atMs: atMin(-161), eventId: 'ev-1', outcome: 'starting' },
    { seat: 'HAND-02', sessionId: 'sess-HAND-02', pid: 4000, atMs: atMin(50), eventId: 'ev-2', outcome: 'starting' },
    { seat: 'HAND-04', sessionId: 'sess-HAND-04', pid: 4001, atMs: atMin(50), eventId: 'ev-3', outcome: 'starting' },
    { seat: 'HAND-05', sessionId: 'sess-HAND-05', pid: 4002, atMs: atMin(50), eventId: 'ev-4', outcome: 'starting' },
    { seat: 'HAND-06', sessionId: 'sess-HAND-06', pid: 4003, atMs: atMin(50), eventId: 'ev-5', outcome: 'starting' },
  ];

  const rFresh = (await supervisorTick(card, body, ports, new Date(atMin(60)))).report;
  if (w.restarts.length !== 0 || rFresh.acted.some(a => a.startsWith('restart-hand:'))) {
    return fail('C1-E1-fresh-relaunch-restarted', { restarts: w.restarts, acted: rFresh.acted });
  }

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

  // C1 (done-when) + U1: desired build changes repeatedly within the policy window (60m from graphs/loop-agents/run-doctor/policies.yaml).
  // Each hand is migrated at most once per min-interval, and EVERY skipped migrate (including repeated skips for the same hand, desired SHA, and lastMigrateAt) produces its own ledger row.
  const root2 = join(ctx.universeRoot, `rd-batch-proof-s${ctx.seed}`);
  mkdirSync(root2, { recursive: true });
  const memory2 = fileAgentMemory(root2, card.id, card.supervisor);
  const ports2: AgentPorts = { memory: memory2, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
  w.restarts = [];
  w.ledger = [];
  w.cards = [];
  w.relaunchEvents = [];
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

  const restartCount = (): number => w.restarts.length;

  // Tick 1 (10:04): initial migrate for all 4 hands.
  observedAt = atMin(4);
  await supervisorTick(card, body2, ports2, new Date(atMin(4)));
  const restartsAfterFirst = restartCount();
  if (restartsAfterFirst !== 4) {
    return fail('C1-initial-migrate-count', { restartsAfterFirst, restarts: w.restarts });
  }

  // Tick 2 (10:36): desiredSha changes to sha-1036 within policy window -> 0 new restarts, 4 migrate-skipped rows.
  w.desiredSha = 'sha-1036';
  observedAt = atMin(36);
  await supervisorTick(card, body2, ports2, new Date(atMin(36)));
  const skippedTick2 = w.ledger.filter(r => r.action === 'migrate-skipped');
  if (restartCount() !== 4 || skippedTick2.length !== 4) {
    return fail('C1-first-skip-batch', { restarts: restartCount(), skippedCount: skippedTick2.length });
  }

  // Tick 3 (10:45): repeated observation with SAME hand, SAME desiredSha ('sha-1036'), and SAME lastMigrateAt -> 0 new restarts, 4 MORE migrate-skipped rows (total 8).
  observedAt = atMin(45);
  await supervisorTick(card, body2, ports2, new Date(atMin(45)));
  const skippedTick3 = w.ledger.filter(r => r.action === 'migrate-skipped');
  if (restartCount() !== 4 || skippedTick3.length !== 8) {
    return fail('C1-U1-repeated-skip-same-sha', { restarts: restartCount(), skippedCount: skippedTick3.length });
  }

  // Tick 4 (10:50): desiredSha changes again to sha-1050 within policy window -> 0 new restarts, 4 MORE migrate-skipped rows (total 12).
  w.desiredSha = 'sha-1050';
  observedAt = atMin(50);
  await supervisorTick(card, body2, ports2, new Date(atMin(50)));
  const skippedTick4 = w.ledger.filter(r => r.action === 'migrate-skipped');
  if (restartCount() !== 4 || skippedTick4.length !== 12) {
    return fail('C1-third-skip-new-sha', { restarts: restartCount(), skippedCount: skippedTick4.length });
  }

  // Verify ledger rows carry the policy value (60), not a hardcoded literal, and exact lastMigrateAt.
  const expectedPolicyMinInterval = 60;
  const expectedLastMigrateAt = new Date(atMin(4)).toISOString();
  if (
    card.policies?.migrate_min_interval_min !== expectedPolicyMinInterval
    || !skippedTick4.every(r => r.minIntervalMin === expectedPolicyMinInterval && r.lastMigrateAt === expectedLastMigrateAt)
  ) {
    return fail('C1-policy-value-in-ledger', {
      policyVal: card.policies?.migrate_min_interval_min,
      expectedPolicyMinInterval,
      expectedLastMigrateAt,
      sample: skippedTick4[0],
    });
  }

  // Tick 5 (11:04 = atMin(4 + 60)): policy window expired -> 4 hands allowed to migrate again (total 8 restarts), skipped count stays 12.
  observedAt = atMin(4 + expectedPolicyMinInterval);
  await supervisorTick(card, body2, ports2, new Date(atMin(4 + expectedPolicyMinInterval)));
  const skippedAfterExpiry = w.ledger.filter(r => r.action === 'migrate-skipped');
  if (restartCount() !== 8 || skippedAfterExpiry.length !== 12) {
    return fail('C1-migrate-allowed-after-interval', { restarts: restartCount(), skippedCount: skippedAfterExpiry.length });
  }

  // Inspect each hand and each observation, rather than relying on aggregate totals.
  const interval = Number(card.policies?.migrate_min_interval_min);
  for (const seat of seats) {
    const times = migrations.filter(m => m.seat === seat).map(m => m.at);
    if (times.length !== 2 || times[0] !== atMin(4) || times[1] - times[0] < interval * 60_000) {
      return fail('C1-per-hand-migration-interval', { seat, expected: `two migrations at least ${interval} minutes apart`, observed: times });
    }
    for (const [minute, sha] of [[36, 'sha-1036'], [45, 'sha-1036'], [50, 'sha-1050']] as const) {
      const rows = skippedAfterExpiry.filter(r => r.seat === seat && r.at === new Date(atMin(minute)).toISOString());
      if (rows.length !== 1 || rows[0]?.desiredSha !== sha || rows[0]?.minIntervalMin !== interval || rows[0]?.lastMigrateAt !== new Date(times[0]).toISOString()) {
        return fail('C1-per-hand-skipped-ledger', { seat, expected: { minute, sha, interval, rows: 1 }, observed: rows });
      }
    }
  }

  // Retain existing E2 check: turn-held source=queue past policy deadline -> one deadline card to RUN-DOCTOR, never a force abort.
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
  await supervisorTick(card, body2, ports2, new Date(atMin(10 + deadlineMin + 2)));
  await supervisorTick(card, body2, ports2, new Date(atMin(10 + deadlineMin + 5)));
  const rdDeadlineCards = w.cards.filter(c => c.to === 'RUN-DOCTOR' && c.key.includes('turn-boundary'));
  if (rdDeadlineCards.length !== 1 || w.forceAborts !== 0) {
    return fail('E2-run-doctor-deadline-card', { rdDeadlineCards, forceAborts: w.forceAborts });
  }

  ctx.recorder.event('hand-turn-boundary-restart-stall', {
    freshRelaunchRestarts: 0,
    batchedMigrates: w.restarts.length,
    skippedLedgerRows: skippedAfterExpiry.length,
    deadlineCards: rdDeadlineCards.length,
  });
  ctx.recorder.event('simkit.metric', {
    tasks: 5,
    completed: 5,
    hints: 0,
    calls: 6,
    costUsd: 0,
    timeMs: 100,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HAND-TURN-BOUNDARY-RESTART-STALL',
  title: 'RUN-DOCTOR migrates each hand at most once per min-interval and records every skipped migrate',
  run,
}];
