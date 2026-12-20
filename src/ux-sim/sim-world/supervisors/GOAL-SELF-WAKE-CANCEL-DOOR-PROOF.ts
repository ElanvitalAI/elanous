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
      const evidence = { cancelled: result.cancelled?.length, saved: result.saved, remaining, otherRemaining, opened, afterRestart };
      ctx.recorder.event('self-wake-cancel-door', evidence);
      if (result.cancelled?.length !== 15 || result.saved !== true || remaining !== 0 || otherRemaining !== 1 || opened !== 0 || afterRestart !== 0)
        return { ok: false, reason: 'cancel all lost atomic durable session scope', diff: JSON.stringify(evidence) };
      return { ok: true };
    } finally { first.dispose(); other.dispose(); }
  },
};
export const simWorldScenarios = [scenario] as const;
