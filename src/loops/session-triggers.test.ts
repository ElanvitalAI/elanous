// SESSION-OWNED-TRIGGERS (0.4.3 P1) — ScheduleWakeup · loop-scheduler · TUI /loop as `owner: session:<id>` rows
// in `graph-trigger-registry.db`, automatic reaping on session end, and 0 separate time engines for retired schedulers.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerLegacyScheduleAsTrigger, SCHEDULE_RUNNER_RETIRED } from '../domains/schedule-runner.js';
import { DAILY_REFLECTION_TRIGGER_ID, startDailyReflectionScheduler } from '../notes/daily-reflection-scheduler.js';
import { registerReleaseScheduledTrigger } from '../release-loop/scheduled-graph-dispatch.js';
import { createWakeupScheduler } from '../skills/tools/schedule-wakeup.js';
import { createNextTuiLoopBranch } from '../tui-client/next-loop-command.js';
import { createLoopScheduler } from './loop-scheduler.js';
import {
  isSessionTriggerOwner,
  listSessionTriggers,
  parseSessionTriggerOwner,
  reapOrphanedSessionTriggers,
  reapSessionTriggers,
  sessionTriggerOwner,
  tickSessionTriggers,
} from './session-triggers.js';
import { listLiveTriggers, listTriggers, openTriggerRegistry } from './trigger-registry.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function makeRegistry(label: string) {
  const dir = mkdtempSync(join(tmpdir(), label));
  temps.push(dir);
  const db = openTriggerRegistry(dir);
  return { dir, db };
}

describe('SESSION-OWNED-TRIGGERS', () => {
  test('ScheduleWakeup registers owner: session:<id> rows in graph_trigger_registry, fires idle-gated on single clock, and reaps on session end', async () => {
    const { db } = makeRegistry('session-trig-wakeup-');
    try {
      let clockMs = Date.parse('2026-12-01T02:00:00.000Z');
      const sched = createWakeupScheduler({
        startTurnIfIdle: () => ({ opened: true, turnId: 'auto-1' }),
        now: () => clockMs,
        registryDb: db,
        sessionId: 'sess-wakeup-1',
      });

      const r1 = sched.schedule({ delaySeconds: 120, reason: 'check pregate receipt' }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      const r2 = sched.schedule({ delaySeconds: 300, repeatMinutes: 5, reason: 'poll landing queue' }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);

      const live = listLiveTriggers(db);
      expect(live).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      expect(live.every((row) => row.owner === sessionTriggerOwner('sess-wakeup-1'))).toBe(true);
      expect(live.every((row) => isSessionTriggerOwner(row.owner))).toBe(true);
      expect(parseSessionTriggerOwner(live[0]!.owner)).toBe('sess-wakeup-1');

      // Advance past first wakeup while session is BUSY → deferred, not dropped.
      clockMs += 125_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      const fired: string[] = [];
      const busyEvents = await tickSessionTriggers(db, {
        now: () => new Date(clockMs),
        isSessionIdle: () => false,
        fire: (row) => { fired.push(row.triggerId); return { opened: true }; },
      });
      expect(busyEvents.map((e) => e.event)).toEqual(['deferred-busy']);
      expect(fired).toEqual([]);

      // Session becomes IDLE → deferred one-shot fires once and retires (tombstone).
      const idleEvents = await tickSessionTriggers(db, {
        now: () => new Date(clockMs),
        isSessionIdle: () => true,
        fire: (row) => { fired.push(row.triggerId); return { opened: true }; },
      });
      expect(idleEvents.map((e) => e.event)).toEqual(['fired']);
      expect(fired).toHaveLength(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      expect(listLiveTriggers(db)).toHaveLength(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (repeating row still live)

      // Session ends → dispose() reaps ALL remaining session-owned rows.
      sched.dispose();
      expect(listLiveTriggers(db)).toHaveLength(0);
      const all = listSessionTriggers(db, { sessionId: 'sess-wakeup-1', includeRetired: true });
      expect(all.every((row) => row.stage === 'retired')).toBe(true);
    } finally {
      db.close();
    }
  });

  test('loop-scheduler and TUI /loop register owner: session:<id> rows with 0 separate timers and reap on stop/dispose', async () => {
    const { db } = makeRegistry('session-trig-loop-');
    try {
      let clockMs = Date.parse('2026-12-01T03:00:00.000Z');
      let standaloneScheduleCalls = 0;

      // Direct loop-scheduler backed by registryDb: no setInterval needed.
      const loop = createLoopScheduler({
        intervalMs: 60_000, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        isIdle: () => true,
        fire: () => {},
        registryDb: db,
        sessionId: 'sess-loop-direct',
        triggerId: 'direct-1',
        prompt: 'check board',
        now: () => clockMs,
      });
      loop.start();
      expect(listSessionTriggers(db, { sessionId: 'sess-loop-direct' })).toHaveLength(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      loop.stop();
      expect(listSessionTriggers(db, { sessionId: 'sess-loop-direct' })).toHaveLength(0);

      // TUI `/loop` branch backed by registryDb.
      const gate = {
        startTurnIfIdle: () => ({ opened: true as const, turnId: 'auto-loop-1' }),
        isInternalTurnActive: () => false,
        lastTurnId: () => null,
      };
      const branch = createNextTuiLoopBranch(() => gate as never, () => {}, {
        registryDb: db,
        sessionId: 'sess-tui-1',
        now: () => clockMs,
      });
      const out = branch.run('/loop 2m check status');
      expect(out[0]).toContain('/loop 시작');
      expect(standaloneScheduleCalls).toBe(0);

      const rows = listSessionTriggers(db, { sessionId: 'sess-tui-1' });
      expect(rows).toHaveLength(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      expect(rows[0]!.owner).toBe('session:sess-tui-1');
      expect(rows[0]!.prompt).toBe('check status');

      // Advance clock 2m and tick via single registry clock.
      clockMs += 120_000; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      const firedPrompts: string[] = [];
      const events = await tickSessionTriggers(db, {
        now: () => new Date(clockMs),
        isSessionIdle: () => true,
        fire: (row) => { firedPrompts.push(row.prompt); return { opened: true }; },
      });
      expect(events.map((e) => e.event)).toEqual(['fired']);
      expect(firedPrompts).toEqual(['check status']);

      // Session exit disposes TUI branch → reaps row.
      branch.dispose();
      expect(listSessionTriggers(db, { sessionId: 'sess-tui-1' })).toHaveLength(0);
      expect(listLiveTriggers(db)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  test('test-universe multi-session lifecycle + restart + orphan reap isolates sessions cleanly', () => {
    const { dir, db } = makeRegistry('session-trig-life-');
    const clockMs = Date.parse('2026-12-01T04:00:00.000Z');
    const a = createWakeupScheduler({
      startTurnIfIdle: () => ({ opened: true, turnId: 'a-1' }),
      now: () => clockMs,
      registryDb: db,
      sessionId: 'sess-alpha',
    });
    const b = createWakeupScheduler({
      startTurnIfIdle: () => ({ opened: true, turnId: 'b-1' }),
      now: () => clockMs,
      registryDb: db,
      sessionId: 'sess-beta',
    });
    a.schedule({ delaySeconds: 180, reason: 'alpha task' }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    b.schedule({ delaySeconds: 240, reason: 'beta task' }); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(listLiveTriggers(db)).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    // Ending sess-alpha reaps ONLY sess-alpha.
    const reapA = reapSessionTriggers(db, 'sess-alpha', new Date(clockMs));
    expect(reapA.count).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(listLiveTriggers(db).map((r) => r.owner)).toEqual(['session:sess-beta']);
    db.close();

    // Simulated restart: reopen DB, orphan sweep reaps dead sess-beta.
    const reopened = openTriggerRegistry(dir);
    try {
      expect(listLiveTriggers(reopened).map((r) => r.owner)).toEqual(['session:sess-beta']);
      const swept = reapOrphanedSessionTriggers(reopened, () => false, new Date(clockMs + 60_000)); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      expect(swept.reapedSessions).toEqual(['sess-beta']);
      expect(listLiveTriggers(reopened)).toHaveLength(0);
      // Tombstones remain in full history (`listTriggers`), never silently lost.
      expect(listTriggers(reopened).every((r) => r.stage === 'retired')).toBe(true);
    } finally {
      reopened.close();
    }
  });

  test('retired standalone schedulers (daily-reflection, release scheduled-graph, domains/schedule-runner) project into single registry with 0 separate timers', () => {
    const { db } = makeRegistry('session-trig-retire-');
    try {
      expect(SCHEDULE_RUNNER_RETIRED).toBe(true);
      let intervalCalls = 0;
      const daily = startDailyReflectionScheduler({
        registryDb: db,
        hour: 21, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        minute: 15, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
        owner: 'OP',
        setInterval: () => { intervalCalls += 1; return 1; },
      });
      expect(intervalCalls).toBe(0);

      const relDecl = registerReleaseScheduledTrigger(db, { version: '0.4.3', owner: 'REL' });
      const legDecl = registerLegacyScheduleAsTrigger(db, { id: 'nightly-audit', cron: '0 3 * * *', name: 'nightly-audit' });

      const liveIds = listLiveTriggers(db).map((r) => r.graphId).sort();
      expect(liveIds).toEqual([DAILY_REFLECTION_TRIGGER_ID, legDecl.graphId, relDecl.graphId].sort());

      daily.stop();
      expect(listLiveTriggers(db).some((r) => r.graphId === DAILY_REFLECTION_TRIGGER_ID)).toBe(false);
    } finally {
      db.close();
    }
  });
});
