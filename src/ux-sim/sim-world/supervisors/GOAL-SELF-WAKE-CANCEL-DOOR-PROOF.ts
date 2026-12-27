import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler, type WakeupSchedulerDeps } from '../../../skills/tools/schedule-wakeup.js';
import type { SimWorldScenario } from '../types.js';

// Actual scheduler, host door, and session files; only time and turn gate are simulated.
const scenario: SimWorldScenario = {
  id: 'GOAL-SELF-WAKE-CANCEL-DOOR-PROOF',
  title: 'cancel all is durable and session scoped through the host tool',
  async run(ctx) {
    let now = 1_000_000, seq = 0, opened = 0;
    const timers = new Map<number, { at: number; fn: () => void }>();
    const deps: WakeupSchedulerDeps = {
      now: () => now,
      setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
      clearTimer: id => { if (typeof id === 'number') timers.delete(id); },
      startTurnIfIdle: () => { opened++; return { opened: true, turnId: `wake-${opened}` }; },
      log: () => {}, notify: () => {}, turnLifeLog: () => {},
    };
    const firstFile = join(ctx.universeRoot, 'first.json');
    const otherFile = join(ctx.universeRoot, 'other.json');
    const first = createWakeupScheduler({ ...deps, persist: createFileWakeupPersistence(firstFile) });
    const other = createWakeupScheduler({ ...deps, persist: createFileWakeupPersistence(otherFile) });
    const call = (args: object) => buildScheduleWakeupHostTool(first).handler(args as never, {} as never) as Promise<any>;
    try {
      for (let i = 0; i < 15; i++) if (!first.schedule({ delaySeconds: 120, reason: `wake ${i}` }).ok) throw new Error('schedule rejected');
      if (!other.schedule({ delaySeconds: 180, reason: 'other session' }).ok) throw new Error('other schedule rejected');
      const result = await call({ action: 'cancel-all' });
      const remaining = (await call({ action: 'list' })).wakeups.length;
      const otherRemaining = other.list().length;
      now += 120_000;
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.fn(); }
      first.dispose();
      const restarted = createWakeupScheduler({ ...deps, persist: createFileWakeupPersistence(firstFile) });
      const afterRestart = restarted.list().length;
      restarted.dispose();
      // E1: a 12h backlog with many expired entries mixed into model-scheduled w24xx wakeups restores only live ones and bulk-cancels them.
      const backlogFile = join(ctx.universeRoot, 'backlog.json');
      const seeded = [
        ...Array.from({ length: 40 }, (_, i) => ({
          id: `w${2000 + i}`, reason: `expired repeat ${i}`, dueAt: now + 60_000, repeatMs: 60_000,
          createdAt: now - 8 * 86_400_000, expiresAt: now - 1000, fireCount: 1, retried: false,
        })),
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `w${2401 + i}`, reason: `model wake ${i}`, dueAt: now + 12 * 3_600_000,
          createdAt: now, fireCount: 0, retried: false,
        })),
      ];
      writeFileSync(backlogFile, JSON.stringify(seeded));
      const mixed = createWakeupScheduler({ ...deps, persist: createFileWakeupPersistence(backlogFile) });
      const mixedTool = (args: object) => buildScheduleWakeupHostTool(mixed).handler(args as never, {} as never) as Promise<any>;
      try {
        const listed = mixed.list().map(e => e.id);
        const mixedCancel = await mixedTool({ action: 'cancel-all' });
        const mixedRemaining = (await mixedTool({ action: 'list' })).wakeups.length;
        const evidence = { cancelled: result.cancelled?.length, saved: result.saved, remaining, otherRemaining, opened, afterRestart, listed: listed.length, mixedCancelled: mixedCancel.cancelled?.length, mixedRemaining };
        ctx.recorder.event('self-wake-cancel-door', evidence);
        const failures: string[] = [];
        if (remaining !== 0) {
          failures.push(`C1 listed wakeup count after the first cancellation: expected 0, observed ${remaining}`);
          failures.push(`U1 listed wakeup count after the first cancellation: expected 0, observed ${remaining}`);
        }
        if (mixedRemaining !== 0) {
          failures.push(`C1 listed wakeup count after cancelling the mixed backlog: expected 0, observed ${mixedRemaining}`);
          failures.push(`E1 listed wakeup count after cancelling the mixed backlog: expected 0, observed ${mixedRemaining}`);
        }
        if (result.cancelled?.length !== 15 || result.saved !== true || remaining !== 0 || otherRemaining !== 1 || opened !== 0 || afterRestart !== 0
          || listed.length !== 10 || mixedCancel.cancelled?.length !== 10 || mixedRemaining !== 0)
          failures.push(`whole result: expected ${JSON.stringify({ cancelled: 15, saved: true, remaining: 0, otherRemaining: 1, opened: 0, afterRestart: 0, listed: 10, mixedCancelled: 10, mixedRemaining: 0 })}, observed ${JSON.stringify(evidence)}`);
        if (failures.length) return { ok: false, diff: failures.join('\u2028') };
      } finally { mixed.dispose(); }
      return { ok: true };
    } finally { first.dispose(); other.dispose(); }
  },
};
export const simWorldScenarios = [scenario] as const;
