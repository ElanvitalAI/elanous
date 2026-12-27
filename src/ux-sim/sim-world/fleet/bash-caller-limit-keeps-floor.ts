// Exercise dispatchBash caller defaultTimeoutMs and maxTimeoutMs against the work-limits.yaml floor with an accelerated external clock.
import { dispatchBash } from '../../../skills/tools/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'BASH-CALLER-LIMIT-KEEPS-FLOOR',
    title: 'Caller timeout defaults and caps preserve the work-limits floor',
    async run(ctx) {
      const saved = process.env.ELANOUS_WORK_LIMITS;
      const original = globalThis.setTimeout;
      // Advance the caller's short 10-minute cap (600_000ms) and 1-minute default (60_000ms) to 10ms;
      // leave the 90-minute (5_400_000ms) and 240-minute (14_400_000ms) deadlines and the child real.
      globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
        original(fn, ms === 600_000 || ms === 60_000 ? 10 : ms, ...args)) as typeof setTimeout;
      try {
        process.env.ELANOUS_WORK_LIMITS = JSON.stringify({ command_max_sec: 14_400 });
        const capped = await dispatchBash(
          { command: 'sleep 0.15', timeout: 5_400_000 },
          { cwd: ctx.universeRoot, maxTimeoutMs: 600_000 },
        );

        process.env.ELANOUS_WORK_LIMITS = JSON.stringify({ command_default_sec: 7_200 });
        const defaulted = await dispatchBash(
          { command: 'sleep 0.15' },
          { cwd: ctx.universeRoot, defaultTimeoutMs: 60_000 },
        );

        const capOk = capped.exitCode === 0 && !capped.timedOut && capped.watchdog === undefined;
        const defaultOk = defaulted.exitCode === 0 && !defaulted.timedOut && defaulted.watchdog === undefined;
        ctx.recorder.event('bash-caller-limit-floor', {
          capOk,
          defaultOk,
          capWatchdog: capped.watchdog?.limitMs,
          defaultWatchdog: defaulted.watchdog?.limitMs,
        });
        return capOk && defaultOk
          ? { ok: true }
          : simWorldFailure(
              'caller timeout cap or default terminated command before work-limits floor',
              JSON.stringify({ capOk, defaultOk, capped: capped.watchdog, defaulted: defaulted.watchdog }),
            );
      } finally {
        globalThis.setTimeout = original;
        if (saved === undefined) delete process.env.ELANOUS_WORK_LIMITS;
        else process.env.ELANOUS_WORK_LIMITS = saved;
      }
    },
  },
];
