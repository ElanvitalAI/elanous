// LOOP-RETRY-WAIT-STUCK (0.4.2 P0) — Overdue retry-wait rows must retry within <= 2 minutes without starvation
// by new condition/cron fires or stale --if-stale skips, and must recover across all 4 fault paths:
//   (1) retry-wait row read failure -> recovery -> retry execution recorded
//   (2) retry state write failure -> recovery -> retry execution recorded
//   (3) concurrent ticks -> single retry execution recorded without double-dispatch
//   (4) process restart during retry-wait -> reopened registry retries on next tick
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Command } from 'commander';
import { beat } from '../kit/heartbeat/index.js';
import { buildAgentDump, loadLoopDumpPolicy, type AgentFacts } from '../loop-agent/v3/loop-dump.js';
import type { ConditionProbes } from './trigger-conditions.js';
import { registerTriggerCommands } from './trigger-cli.js';
import { lastTriggerTickBeat, tickIsStale } from './trigger-pulse.js';
import {
  isRetryDue,
  listDueRetryWait,
  listFires,
  openTriggerRegistry,
  readTriggerDecl,
  registerTrigger,
  tickTriggers,
  type FireUpdateFields,
  type TriggerDecl,
  type TriggerTickDeps,
} from './trigger-registry.js';

const repoRoot = resolve(import.meta.dir, '../..');
const oneMinuteMs = 60_000;
const retrySlaMs = 2 * oneMinuteMs;
const baseEpochMs = Date.UTC(2026, 11, 1, 7, 30, 0);
const isoAt = (offsetMs: number): string => new Date(baseEpochMs + offsetMs).toISOString();

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface RetryExecution {
  graphId: string;
  window: string;
  attempt: number;
  runId: string;
  executedAtMs: number;
}

function makeUniverse(opts: { conditionMet?: boolean; regOffsetMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'loop-retry-wait-stuck-'));
  tempDirs.push(root);
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat-state');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(seatState, { recursive: true });

  const db = openTriggerRegistry(stateRoot);
  const judgeDecl = readTriggerDecl(join('graphs', 'triggers', 'judge-butler.yaml'), repoRoot);
  const trainDecl = readTriggerDecl(join('graphs', 'triggers', 'train-manager-agent.yaml'), repoRoot);
  const regTime = new Date(baseEpochMs + (opts.regOffsetMs ?? 0));
  registerTrigger(db, judgeDecl, { now: regTime });
  registerTrigger(db, trainDecl, { now: regTime });
  db.query(`UPDATE graph_trigger_registry SET stage = 'live'`).run();

  let clockMs = baseEpochMs;
  const executions: RetryExecution[] = [];
  const cards: Array<{ owner: string; body: string }> = [];

  const probes: ConditionProbes = {
    now: () => new Date(clockMs),
    watch: async () => (opts.conditionMet ? `edge-${clockMs}` : null),
    readJson: () => undefined,
    readLines: () => [],
    mtimeMs: () => (opts.conditionMet ? clockMs : null),
    cells: async () => [],
    idleSeats: async () => [],
    landedCount: async () => 0,
    handsUpCount: async () => 0,
    publishedVersions: async () => [],
    installedVersion: async () => null,
  };

  const makeDeps = (overrides: Partial<TriggerTickDeps> = {}): TriggerTickDeps => ({
    now: () => new Date(clockMs),
    vars: { seatState, stateRoot },
    probes,
    runGraph: async (decl: TriggerDecl, input, runId) => {
      executions.push({
        graphId: decl.graphId,
        window: input.window,
        attempt: input.attempt,
        runId,
        executedAtMs: clockMs,
      });
      return { status: 'done', runId };
    },
    postCard: async (owner, body) => {
      cards.push({ owner, body });
      return `card-${cards.length}`;
    },
    scheduleAction: async () => {},
    ...overrides,
  });

  const injectRetryWait = (
    targetDb: ReturnType<typeof openTriggerRegistry>,
    graphId: string,
    windowIso: string,
    attempt: number,
    nextRetryIso: string | null,
    error = 'graph run failed: ended at failed',
  ) => {
    targetDb.query(
      `INSERT OR REPLACE INTO graph_trigger_fires
       (graph_id, window, stage, status, attempt, next_retry_at, error, updated_at)
       VALUES (?, ?, 'live', 'retry-wait', ?, ?, ?, ?)`,
    ).run(graphId, windowIso, attempt, nextRetryIso, error, isoAt(-5 * oneMinuteMs));
  };

  return {
    root,
    stateRoot,
    seatState,
    db,
    executions,
    cards,
    getClockMs: () => clockMs,
    setClockMs: (ms: number) => { clockMs = ms; },
    makeDeps,
    injectRetryWait,
  };
}

function buildDumpFor(graphId: string, address: string, fires: ReturnType<typeof listFires>, now: Date) {
  const facts: AgentFacts = {
    id: graphId,
    address,
    name: address,
    host: 'test-host',
    space: 'SUP',
    l0: 'OP',
    rank: 'supervisor',
    level: 'live',
    levelBy: 'agent.yaml',
    liveness: 'alive',
    lastTickAt: now.toISOString(),
    cadenceMin: 10,
    staleAfterMin: 30,
    refused: null,
    llm: { voiceModel: 'neutral-voice', turnsPerHour: 10, voicePerHourMax: 10 },
    judgeTurnsMs: [],
    voiceTurnsMs: [],
    rightsProfile: 'coordinator',
    triggers: [{
      graphId,
      stage: 'live',
      lastStatus: fires[0]?.status ?? null,
      lastAt: fires[0]?.dispatchedAt ?? now.toISOString(),
      lastWindow: fires[0]?.window ?? null,
      schedule: 'condition (cooldown 2m)',
    }],
    fires: fires.map(f => ({
      graphId: f.graphId,
      window: f.window,
      status: f.status,
      attempt: f.attempt,
      dispatchedAt: f.dispatchedAt,
      nextRetryAt: f.nextRetryAt,
      error: f.error,
    })),
    journal: [],
    cases: [],
    exec: [],
    lastTick: { at: now.toISOString(), acted: ['retried'], refused: [], failed: [], deferred: [], kpiLine: null, kpiOk: true },
    mail: { unread: 0, oldestUnreadAt: null, unreadRows: [], sent: [] },
    kpis: [],
    kpiHistory: [],
    incidents: [],
    speak: [],
    logs: [],
    unreadable: [],
  };
  return buildAgentDump(facts, now, loadLoopDumpPolicy(join(repoRoot, 'graphs', 'policies', 'loop-dump.yaml')), 120);
}

describe('LOOP-RETRY-WAIT-STUCK — overdue retry-wait SLA <= 2m & zero loop-dump delay', () => {
  test('E4: JUDGE-BUTLER (attempt 0) and TRAIN-MANAGER (attempt 1) overdue retry-wait rows both execute within <= 2m and leave 0 overdue rows in loop dump', async () => {
    const u = makeUniverse({ conditionMet: true, regOffsetMs: -30 * oneMinuteMs });
    try {
      const judgeWin = isoAt(-15 * oneMinuteMs);
      const trainWin = isoAt(-10 * oneMinuteMs);
      // Both rows have scheduled retry timestamps 60s before the next tick (within <= 2m SLA)
      const judgeDueMs = baseEpochMs - oneMinuteMs;
      const trainDueMs = baseEpochMs - 30_000;
      u.injectRetryWait(u.db, 'judge-butler', judgeWin, 0, new Date(judgeDueMs).toISOString());
      u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, new Date(trainDueMs).toISOString());

      expect(listDueRetryWait(u.db, new Date(baseEpochMs)).map(f => f.graphId).sort()).toEqual([
        'judge-butler',
        'train-manager-agent',
      ]);

      const events = await tickTriggers(u.db, u.makeDeps());

      // Verify both overdue retry-wait rows were retried and executed within <= 2 minutes of scheduled time
      const judgeExec = u.executions.find(e => e.graphId === 'judge-butler' && e.window === judgeWin);
      const trainExec = u.executions.find(e => e.graphId === 'train-manager-agent' && e.window === trainWin);
      expect(judgeExec?.attempt).toBe(1);
      expect(trainExec?.attempt).toBe(2);
      expect(judgeExec!.executedAtMs - judgeDueMs <= retrySlaMs).toBe(true);
      expect(trainExec!.executedAtMs - trainDueMs <= retrySlaMs).toBe(true);
      expect(events.some(e => e.graphId === 'judge-butler' && e.window === judgeWin && e.event === 'fired')).toBe(true);
      expect(events.some(e => e.graphId === 'train-manager-agent' && e.window === trainWin && e.event === 'fired')).toBe(true);

      // Verify next_retry_at is cleared and loop dump reports 0 overdue retry-wait rows for both agents
      const judgeFires = listFires(u.db, 'judge-butler');
      const trainFires = listFires(u.db, 'train-manager-agent');
      const judgeRow = judgeFires.find(f => f.window === judgeWin)!;
      const trainRow = trainFires.find(f => f.window === trainWin)!;
      expect(judgeRow.status).toBe('dispatched');
      expect(judgeRow.nextRetryAt).toBeNull();
      expect(trainRow.status).toBe('dispatched');
      expect(trainRow.nextRetryAt).toBeNull();
      expect(listDueRetryWait(u.db, new Date(baseEpochMs)).length).toBe(0);

      const judgeDump = buildDumpFor('judge-butler', 'JUDGE-BUTLER', judgeFires, new Date(baseEpochMs));
      const trainDump = buildDumpFor('train-manager-agent', 'TRAIN-MANAGER', trainFires, new Date(baseEpochMs));
      expect(judgeDump.blocker.code === 'retry-wait').toBe(false);
      expect(trainDump.blocker.code === 'retry-wait').toBe(false);
      expect(judgeDump.blocker.line.includes('재시도가 안 일어남')).toBe(false);
      expect(trainDump.blocker.line.includes('재시도가 안 일어남')).toBe(false);
    } finally {
      u.db.close();
    }
  });

  test('E4: missing/null next_retry_at on a retry-wait row is immediately due and never stuck forever', async () => {
    const u = makeUniverse();
    try {
      const win = isoAt(-12 * oneMinuteMs);
      u.injectRetryWait(u.db, 'judge-butler', win, 0, null);
      expect(isRetryDue(null, baseEpochMs)).toBe(true);
      await tickTriggers(u.db, u.makeDeps(), { only: 'judge-butler' });
      expect(u.executions.filter(e => e.graphId === 'judge-butler' && e.window === win).map(e => e.attempt)).toEqual([1]);
      expect(listFires(u.db, 'judge-butler')[0]!.status).toBe('dispatched');
    } finally {
      u.db.close();
    }
  });

  test('E4: late-finishing slow tick beat never masks freshness and --if-stale runs immediately when retry-wait is due', async () => {
    const u = makeUniverse();
    try {
      // Simulate an old slow tick started 25m ago that only finished 10s ago
      beat('trigger-tick', {
        root: u.stateRoot,
        everyMin: 2,
        saw: 10,
        last: isoAt(-25 * oneMinuteMs),
        now: new Date(baseEpochMs - 10_000),
      });
      const lastBeat = lastTriggerTickBeat(u.stateRoot);
      expect(lastBeat).toBe(isoAt(-25 * oneMinuteMs));
      expect(tickIsStale(lastBeat, new Date(baseEpochMs), 100)).toBe(true);

      // Even if a truly fresh tick started 20s ago, an overdue retry-wait row forces --if-stale tick to run
      beat('trigger-tick', {
        root: u.stateRoot,
        everyMin: 2,
        saw: 5,
        last: isoAt(-20_000),
        now: new Date(baseEpochMs - 15_000),
      });
      expect(tickIsStale(lastTriggerTickBeat(u.stateRoot), new Date(baseEpochMs), 100)).toBe(false);

      const trainWin = isoAt(-8 * oneMinuteMs);
      u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, isoAt(-10_000));
      expect(listDueRetryWait(u.db, new Date(baseEpochMs)).length).toBe(1);

      const program = new Command();
      const loopCmd = program.command('loop');
      const dispatched: string[] = [];
      registerTriggerCommands(loopCmd, {
        root: repoRoot,
        stateRoot: u.stateRoot,
        now: () => new Date(baseEpochMs),
        hqGate: null,
        probes: u.makeDeps().probes,
        runGraph: async (decl, input, runId) => {
          dispatched.push(`${decl.graphId}@${input.window}#${input.attempt}`);
          return { status: 'done', runId };
        },
        postCard: async () => 'card-1',
      });
      await program.parseAsync([
        'node', 'eln', 'loop', 'trigger', 'tick',
        '--state-root', u.stateRoot,
        '--if-stale', '100',
        '--json',
      ]);
      expect(dispatched).toContain(`train-manager-agent@${trainWin}#2`);
      expect(listDueRetryWait(u.db, new Date(baseEpochMs)).length).toBe(0);
    } finally {
      u.db.close();
    }
  });
});

describe('LOOP-RETRY-WAIT-STUCK — 4 mandatory fault paths', () => {
  test('Fault 1: injected retry-wait row read failure isolates error -> recovery on next tick executes retry', async () => {
    const u = makeUniverse();
    try {
      const judgeWin = isoAt(-10 * oneMinuteMs);
      const trainWin = isoAt(-8 * oneMinuteMs);
      u.injectRetryWait(u.db, 'judge-butler', judgeWin, 0, isoAt(-45_000));
      u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, isoAt(-45_000));

      let failReadForJudge = true;
      const depsWithReadFault = u.makeDeps({
        readOpenFires: (graphId, statuses) => {
          if (failReadForJudge && graphId === 'judge-butler') {
            throw new Error('SQLITE_BUSY: injected retry-wait read failure');
          }
          const placeholders = statuses.map(() => '?').join(', ');
          return u.db.query(
            `SELECT * FROM graph_trigger_fires WHERE graph_id = ? AND status IN (${placeholders}) ORDER BY COALESCE(next_retry_at, updated_at, window) ASC`,
          ).all(graphId, ...statuses) as Record<string, unknown>[];
        },
      });

      // Tick 1: judge-butler read fails, isolated without crashing tick; train-manager-agent still retries!
      const ev1 = await tickTriggers(u.db, depsWithReadFault);
      expect(ev1.some(e => e.graphId === 'judge-butler' && e.event === 'retry-read-error')).toBe(true);
      expect(u.executions.some(e => e.graphId === 'train-manager-agent' && e.window === trainWin && e.attempt === 2)).toBe(true);
      expect(listFires(u.db, 'judge-butler').find(f => f.window === judgeWin)!.status).toBe('retry-wait');

      // Tick 2 (30s later, within <= 2m SLA): read fault cleared -> judge-butler retries cleanly
      failReadForJudge = false;
      u.setClockMs(baseEpochMs + 30_000);
      const ev2 = await tickTriggers(u.db, depsWithReadFault);
      expect(ev2.some(e => e.graphId === 'judge-butler' && e.window === judgeWin && e.event === 'fired')).toBe(true);
      const judgeExec = u.executions.find(e => e.graphId === 'judge-butler' && e.window === judgeWin);
      expect(judgeExec?.attempt).toBe(1);
      expect(listDueRetryWait(u.db, new Date(u.getClockMs())).length).toBe(0);
    } finally {
      u.db.close();
    }
  });

  test('Fault 2: injected retry state write failure leaves retry-wait intact -> recovery on next tick executes retry', async () => {
    const u = makeUniverse();
    try {
      const trainWin = isoAt(-9 * oneMinuteMs);
      u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, isoAt(-30_000));

      let failWrite = true;
      const depsWithWriteFault = u.makeDeps({
        writeFire: (graphId: string, window: string, fields: FireUpdateFields, at: string, guard) => {
          if (failWrite && graphId === 'train-manager-agent' && guard?.status === 'retry-wait') {
            throw new Error('SQLITE_READONLY: injected retry state write failure');
          }
          const keys = Object.keys(fields);
          const sql = `UPDATE graph_trigger_fires SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = ? WHERE graph_id = ? AND window = ?${guard ? ' AND status = ? AND attempt = ?' : ''}`;
          const params = [...keys.map(k => fields[k as keyof typeof fields] ?? null), at, graphId, window, ...(guard ? [guard.status, guard.attempt] : [])];
          return u.db.query(sql).run(...(params as Array<string | number | null>)).changes === 1;
        },
      });

      // Tick 1: claim write throws -> isolated, target retry window not dispatched, row stays retry-wait
      const ev1 = await tickTriggers(u.db, depsWithWriteFault, { only: 'train-manager-agent' });
      expect(ev1.some(e => e.graphId === 'train-manager-agent' && e.window === trainWin && e.event === 'retry-write-error')).toBe(true);
      expect(u.executions.filter(e => e.window === trainWin).length).toBe(0);
      expect(listFires(u.db, 'train-manager-agent').find(f => f.window === trainWin)!.status).toBe('retry-wait');

      // Tick 2 (30s later): write recovers -> target retry window executes and records dispatched
      failWrite = false;
      u.setClockMs(baseEpochMs + 30_000);
      const ev2 = await tickTriggers(u.db, depsWithWriteFault, { only: 'train-manager-agent' });
      expect(ev2.some(e => e.graphId === 'train-manager-agent' && e.window === trainWin && e.event === 'fired')).toBe(true);
      expect(u.executions.filter(e => e.window === trainWin).map(e => [e.graphId, e.window, e.attempt])).toEqual([['train-manager-agent', trainWin, 2]]);
      expect(listFires(u.db, 'train-manager-agent').find(f => f.window === trainWin)!.status).toBe('dispatched');
    } finally {
      u.db.close();
    }
  });

  test('Fault 3: concurrent ticks injected -> target retry-wait rows execute exactly once with clean execution records', async () => {
    const u = makeUniverse();
    const secondDb = openTriggerRegistry(u.stateRoot);
    try {
      const judgeWin = isoAt(-11 * oneMinuteMs);
      const trainWin = isoAt(-9 * oneMinuteMs);
      u.injectRetryWait(u.db, 'judge-butler', judgeWin, 0, isoAt(-20_000));
      u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, isoAt(-20_000));

      const [evA, evB] = await Promise.all([
        tickTriggers(u.db, u.makeDeps()),
        tickTriggers(secondDb, u.makeDeps()),
      ]);

      const judgeRuns = u.executions.filter(e => e.graphId === 'judge-butler' && e.window === judgeWin);
      const trainRuns = u.executions.filter(e => e.graphId === 'train-manager-agent' && e.window === trainWin);
      expect(judgeRuns.length).toBe(1);
      expect(trainRuns.length).toBe(1);
      expect(judgeRuns[0]!.attempt).toBe(1);
      expect(trainRuns[0]!.attempt).toBe(2);
      const combined = [...evA, ...evB];
      expect(combined.filter(e => e.event === 'fired' && e.window === judgeWin).length).toBe(1);
      expect(combined.filter(e => e.event === 'fired' && e.window === trainWin).length).toBe(1);
      expect(listDueRetryWait(u.db, new Date(baseEpochMs)).length).toBe(0);
    } finally {
      secondDb.close();
      u.db.close();
    }
  });

  test('Fault 4: process restart during retry-wait -> reopened registry picks up and executes retries after restart', async () => {
    const u = makeUniverse();
    const judgeWin = isoAt(-14 * oneMinuteMs);
    const trainWin = isoAt(-12 * oneMinuteMs);
    const dueIso = isoAt(60_000); // scheduled 1 minute in the future before restart
    u.injectRetryWait(u.db, 'judge-butler', judgeWin, 0, dueIso);
    u.injectRetryWait(u.db, 'train-manager-agent', trainWin, 1, dueIso);

    // Tick before due time -> neither target retry window retries yet
    await tickTriggers(u.db, u.makeDeps());
    expect(u.executions.filter(e => e.window === judgeWin || e.window === trainWin).length).toBe(0);

    // Simulate full process restart: close DB handle completely (discard all in-memory state)
    u.db.close();

    // Reopen fresh registry after scheduled retry time (+90s after base = 30s past dueIso, within <= 2m SLA)
    const restartedDb = openTriggerRegistry(u.stateRoot);
    try {
      u.setClockMs(baseEpochMs + 90_000);
      const events = await tickTriggers(restartedDb, u.makeDeps());
      expect(events.some(e => e.graphId === 'judge-butler' && e.window === judgeWin && e.event === 'fired')).toBe(true);
      expect(events.some(e => e.graphId === 'train-manager-agent' && e.window === trainWin && e.event === 'fired')).toBe(true);
      expect(u.executions.find(e => e.graphId === 'judge-butler' && e.window === judgeWin)?.attempt).toBe(1);
      expect(u.executions.find(e => e.graphId === 'train-manager-agent' && e.window === trainWin)?.attempt).toBe(2);
      expect(listDueRetryWait(restartedDb, new Date(u.getClockMs())).length).toBe(0);
    } finally {
      restartedDb.close();
    }
  });
});
