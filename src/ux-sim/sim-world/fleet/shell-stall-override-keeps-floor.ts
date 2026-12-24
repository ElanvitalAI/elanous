// Exercise the Bash dispatch and its real watchdog with an accelerated external clock.
import { dispatchBash } from '../../../skills/tools/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SHELL-STALL-OVERRIDE-KEEPS-FLOOR',
  title: 'Shell stall overrides preserve the policy floor',
  async run(ctx) {
    const keys = ['ELANOUS_WORK_LIMITS', 'ELANOUS_SHELL_STALL_MS'] as const;
    const saved = keys.map(key => process.env[key]);
    const original = globalThis.setTimeout;
    // Advance the 180-second deadline to 10ms. Other deadlines and the actual child stay real.
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      original(fn, ms === 180_000 ? 10 : ms, ...args)) as typeof setTimeout;
    try {
      process.env.ELANOUS_WORK_LIMITS = '{"command_silent_sec":7200,"command_max_sec":7201}';
      process.env.ELANOUS_SHELL_STALL_MS = '180000';
      const env = await dispatchBash({ command: 'sleep 0.15', timeout: 7201000 }, { cwd: ctx.universeRoot });
      delete process.env.ELANOUS_SHELL_STALL_MS;
      const option = await dispatchBash({ command: 'sleep 0.15', timeout: 7201000 }, { cwd: ctx.universeRoot, stallMs: 180000 });
      const envOk = env.exitCode === 0 && env.watchdog === undefined;
      const optionOk = option.exitCode === 0 && option.watchdog === undefined;
      ctx.recorder.event('shell-stall-floor', { envOk, optionOk, env: env.watchdog?.status, option: option.watchdog?.status });
      return envOk && optionOk ? { ok: true } : simWorldFailure('180-second override stopped a silent command', JSON.stringify({ envOk, optionOk, env: env.watchdog, option: option.watchdog }));
    } finally {
      globalThis.setTimeout = original;
      keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
    }
  },
}];
