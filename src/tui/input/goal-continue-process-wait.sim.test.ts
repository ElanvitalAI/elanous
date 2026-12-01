/**
 * AUTO-CONTINUE-SKIP-PROCESS-WAIT synthetic verification suite.
 *
 * Proves with independent expectations (zero output-text regex / keyword matching):
 *  1. Structured external runtime process-wait turns do not increment `planConsecutive` or
 *     consume `plan-limit`, while preserving any prior streak (never resetting it arbitrarily).
 *  2. Once `process_wait.exit` (`completed`) arrives, normal consecutive plan turns resume
 *     counting from the preserved streak and stop at the exact `plan-limit` cap.
 *  3. Output prose ("Waiting for process <id>") without a structured `processWait` signal
 *     NEVER bypasses `plan-limit` (unsupported providers keep existing behavior).
 *  4. Failure (`failed: true`), cancellation (`stopReason: 'cancelled'`, aborted `startNextTuiTurn`),
 *     exited waits (`failed | cancelled | timeout`), mismatched `turnId`, duplicate/out-of-order `seq`,
 *     multi-wait correlation, and transport disconnect invalidation all fail closed.
 *  5. Untrusted wire validation (`parseProcessWaitWire`) and `startNextTuiTurn` forwarding preserve
 *     only valid correlated `ProcessWaitState` records.
 */
import { describe, expect, test } from 'bun:test';
import {
  createGoalContinue,
  createProcessWaitTracker,
  DEFAULT_PLAN_CONTINUE_LIMIT,
  isTurnProcessWait,
  parseProcessWaitWire,
  PROCESS_WAIT_WIRE_SCHEMA,
  type ProcessWaitEvent,
  type ProcessWaitState,
} from './goal-continue.js';
import type { StartTurnIfIdleOptions, StartTurnIfIdleResult } from './internal-turn.js';
import type { PlanWire, PlanWireStep } from '../../code-edit/plan-wire.js';
import { startNextTuiTurn } from '../core/turn.js';

function createHarness(planContinueLimit = DEFAULT_PLAN_CONTINUE_LIMIT) {
  const opened: Array<{ text: string; origin?: string }> = [];
  const events: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
  const notices: string[] = [];
  const blocks: unknown[][] = [];
  const gc = createGoalContinue({
    planContinueLimit,
    onBlocked: (...args) => blocks.push(args),
    startTurnIfIdle: (text: string, opts: StartTurnIfIdleOptions): StartTurnIfIdleResult => {
      opened.push({ text, origin: opts.origin });
      return { opened: true, turnId: `t-${opened.length}` } as StartTurnIfIdleResult;
    },
    isEnabled: () => true,
    notify: (line) => notices.push(line),
    log: (category, event, data) => events.push({ category, event, data }),
    seat: 'SIM',
  });
  return { gc, opened, events, notices, blocks };
}

const openPlan = (steps: PlanWireStep[] = [{ status: 'pending', step: 'run integration suite' }]): PlanWire => ({
  version: 2,
  versionAtTurnStart: 1,
  steps,
});

function makeEnter(turnId: string, waitId: string, seq: number, targetId = 'proc-42'): ProcessWaitEvent {
  return {
    kind: 'process_wait.enter',
    schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
    provider: 'sim-runtime',
    sessionId: 'sess-1',
    turnId,
    waitId,
    target: { namespace: 'exec-job', id: targetId },
    seq,
  };
}

function makeExit(
  turnId: string,
  waitId: string,
  seq: number,
  outcome: 'completed' | 'failed' | 'cancelled' | 'timeout',
  targetId = 'proc-42',
  exitCode?: number,
): ProcessWaitEvent {
  return {
    kind: 'process_wait.exit',
    schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
    provider: 'sim-runtime',
    sessionId: 'sess-1',
    turnId,
    waitId,
    target: { namespace: 'exec-job', id: targetId },
    seq,
    outcome,
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

describe('AUTO-CONTINUE-SKIP-PROCESS-WAIT: structured process-wait skips planConsecutive without prose matching', () => {
  test('repeated process-wait turns do not consume plan-limit, preserve prior streak, and resume normal counting after exit', () => {
    const h = createHarness(DEFAULT_PLAN_CONTINUE_LIMIT);
    const tracker = createProcessWaitTracker();

    // 4 real plan turns -> independent expected planConsecutive = 4.
    for (let i = 1; i <= 4; i++) {
      h.gc.noteTurnEnded({ turnId: `real-${i}`, lines: ['working on plan'], plan: openPlan() });
      expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
      expect(h.events.at(-1)?.data.n).toBe(i);
    }

    // 15 consecutive structured process-wait turns (> DEFAULT_PLAN_CONTINUE_LIMIT = 10):
    // must NOT trip plan-limit and must keep prior streak = 4 intact (no arbitrary reset).
    for (let w = 1; w <= 15; w++) {
      const turnId = `wait-turn-${w}`;
      const waitId = `wait-${w}`;
      expect(tracker.apply(makeEnter(turnId, waitId, w))).toBe(true);
      const activeWait = tracker.activeForTurn('sess-1', turnId);
      expect(activeWait?.phase).toBe('waiting');

      h.gc.noteTurnEnded({
        turnId,
        lines: ['plain status line with no magic phrase'],
        plan: openPlan(),
        processWait: activeWait,
      });
      expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open-process-wait' });
      expect(h.events.at(-1)?.data).toMatchObject({ opened: true, reason: 'plan-open-process-wait', n: 4, waitId });
      expect(h.blocks.length).toBe(0);
    }

    // Wait completes -> remaining 6 real plan turns (4 + 6 = 10) succeed, 11th hits plan-limit.
    expect(tracker.apply(makeExit('wait-turn-15', 'wait-15', 16, 'completed', 'proc-42', 0))).toBe(true);
    expect(tracker.activeForTurn('sess-1', 'wait-turn-15')).toBeUndefined();

    for (let i = 5; i <= DEFAULT_PLAN_CONTINUE_LIMIT; i++) {
      h.gc.noteTurnEnded({ turnId: `resume-${i}`, lines: ['resuming after wait'], plan: openPlan() });
      expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
      expect(h.events.at(-1)?.data.n).toBe(i);
    }

    // Exceeding the cap on the next real plan turn stops with plan-limit (10/10).
    h.gc.noteTurnEnded({ turnId: 'resume-11', lines: ['still open'], plan: openPlan() });
    expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
    expect(h.blocks.length).toBe(1);
    expect(h.blocks[0]).toEqual(['HUMAN_DECISION', 'plan-limit', expect.stringContaining('10/10'), 'plan-limit']);
  });

  test('prose text "Waiting for process <id>" without structured processWait NEVER skips planConsecutive', () => {
    const h = createHarness(3);
    for (let i = 1; i <= 3; i++) {
      h.gc.noteTurnEnded({
        turnId: `prose-${i}`,
        lines: [`Waiting for process ${10000 + i}`, 'Still waiting on background process'],
        plan: openPlan(),
      });
      expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
      expect(h.events.at(-1)?.data.n).toBe(i);
    }
    h.gc.noteTurnEnded({
      turnId: 'prose-4',
      lines: ['Waiting for process 99999'],
      plan: openPlan(),
    });
    expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
    expect(h.blocks.length).toBe(1);
  });

  test('failure, cancellation, exited waits (failed/cancelled/timeout), and turnId mismatch all preserve strict boundaries', () => {
    const h = createHarness(2);
    const tracker = createProcessWaitTracker();

    // 1. Failed turn with active processWait must NOT arm or open continuation.
    tracker.apply(makeEnter('t-fail', 'w-fail', 1));
    h.gc.noteTurnEnded({
      turnId: 't-fail',
      failed: true,
      lines: ['runtime error'],
      plan: openPlan(),
      processWait: tracker.activeForTurn('sess-1', 't-fail'),
    });
    expect(h.gc.check()).toEqual({ opened: false, reason: 'not-armed' });

    // 2. Mismatched turnId cannot skip planConsecutive.
    tracker.apply(makeEnter('other-turn', 'w-other', 1));
    h.gc.noteTurnEnded({
      turnId: 'curr-turn-1',
      lines: ['…'],
      plan: openPlan(),
      processWait: tracker.activeForTurn('sess-1', 'other-turn'),
    });
    expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
    expect(h.events.at(-1)?.data.n).toBe(1);

    // 3. Cancelled stopReason cannot skip planConsecutive.
    tracker.apply(makeEnter('curr-turn-2', 'w-cancel-stop', 1));
    h.gc.noteTurnEnded({
      turnId: 'curr-turn-2',
      stopReason: 'cancelled',
      lines: ['…'],
      plan: openPlan(),
      processWait: tracker.activeForTurn('sess-1', 'curr-turn-2'),
    });
    expect(h.gc.check()).toEqual({ opened: true, reason: 'plan-open' });
    expect(h.events.at(-1)?.data.n).toBe(2);

    // 4. Exited wait states (failed / cancelled / timeout) cannot bypass plan-limit.
    for (const outcome of ['failed', 'cancelled', 'timeout'] as const) {
      const exitedWait: ProcessWaitState = {
        schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
        provider: 'sim-runtime',
        sessionId: 'sess-1',
        turnId: `exited-${outcome}`,
        waitId: `w-${outcome}`,
        target: { namespace: 'exec-job', id: 'proc-99' },
        phase: 'exited',
        seq: 2,
        outcome,
      };
      expect(isTurnProcessWait(exitedWait, `exited-${outcome}`)).toBe(false);
      h.gc.noteTurnEnded({
        turnId: `exited-${outcome}`,
        lines: ['…'],
        plan: openPlan(),
        processWait: exitedWait,
      });
      expect(h.gc.check()).toEqual({ opened: false, reason: 'plan-limit' });
    }
  });

  test('tracker enforces monotonic seq, dedupe, multi-wait independence, and disconnect invalidation', () => {
    const tracker = createProcessWaitTracker();

    // Enter two distinct waits on the same turn.
    expect(tracker.apply(makeEnter('t1', 'w1', 1, 'job-a'))).toBe(true);
    expect(tracker.apply(makeEnter('t1', 'w2', 2, 'job-b'))).toBe(true);
    // Duplicate / stale seq ignored.
    expect(tracker.apply(makeEnter('t1', 'w1', 1, 'job-a'))).toBe(false);
    expect(tracker.apply(makeExit('t1', 'w1', 1, 'completed', 'job-a'))).toBe(false);
    // Target mismatch on exit ignored.
    expect(tracker.apply(makeExit('t1', 'w1', 3, 'completed', 'wrong-job'))).toBe(false);
    // Orphan exit for unknown waitId ignored.
    expect(tracker.apply(makeExit('t1', 'w-missing', 1, 'completed', 'job-x'))).toBe(false);

    // Exiting w1 leaves w2 active.
    expect(tracker.apply(makeExit('t1', 'w1', 3, 'completed', 'job-a', 0))).toBe(true);
    expect(tracker.activeForTurn('sess-1', 't1')?.waitId).toBe('w2');
    // Cannot re-enter an already-exited waitId.
    expect(tracker.apply(makeEnter('t1', 'w1', 4, 'job-a'))).toBe(false);

    // Transport disconnect without reconciliation invalidates remaining active waits to unknown.
    tracker.invalidateTransport('sess-1');
    expect(tracker.activeForTurn('sess-1', 't1')).toBeUndefined();
    expect(tracker.get('sess-1', 't1', 'w2')).toMatchObject({ phase: 'exited', outcome: 'unknown' });
  });

  test('parseProcessWaitWire fails closed on malformed wire inputs and startNextTuiTurn forwards valid processWait', async () => {
    const validRaw = {
      schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
      provider: 'sim-runtime',
      sessionId: 'sess-1',
      turnId: 't-wire',
      waitId: 'w-wire',
      target: { namespace: 'exec-job', id: 'proc-7' },
      phase: 'waiting',
      seq: 3,
    };
    const parsed = parseProcessWaitWire(validRaw);
    expect(parsed).toEqual({
      schemaVersion: PROCESS_WAIT_WIRE_SCHEMA,
      provider: 'sim-runtime',
      sessionId: 'sess-1',
      turnId: 't-wire',
      waitId: 'w-wire',
      target: { namespace: 'exec-job', id: 'proc-7' },
      phase: 'waiting',
      seq: 3,
    });

    // Malformed payloads must return undefined.
    expect(parseProcessWaitWire(null)).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, schemaVersion: 'wrong@1' })).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, waitId: '' })).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, seq: -1 })).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, target: { namespace: 'exec-job', id: '' } })).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, phase: 'waiting', outcome: 'completed' })).toBeUndefined();
    expect(parseProcessWaitWire({ ...validRaw, phase: 'exited' })).toBeUndefined();

    // Forwarded cleanly through NextTuiTurn -> NextTuiTurnOutcome.
    const handle = startNextTuiTurn(
      { sessionId: 'sess-1', text: 'continue' },
      { run: async () => ({ goalComplete: false, planOutcome: openPlan(), processWait: parsed }) },
    );
    const outcome = await handle.done;
    expect(outcome.kind).toBe('completed');
    expect(outcome.processWait).toEqual(parsed);

    // Cancelled turn settles as cancelled without forwarding a live wait.
    const cancelledHandle = startNextTuiTurn(
      { sessionId: 'sess-1', text: 'cancel me' },
      {
        run: async ({ signal }) => {
          await new Promise<void>((resolve) => { signal.addEventListener('abort', () => resolve(), { once: true }); });
          return { goalComplete: false, processWait: parsed };
        },
      },
    );
    cancelledHandle.abort();
    const cancelledOutcome = await cancelledHandle.done;
    expect(cancelledOutcome.kind).toBe('cancelled');
    expect(cancelledOutcome.processWait).toBeUndefined();
  });
});
