// RECOVERY D556AFE7C6F0DB27EE52-231: reproduced on main as an unordered readdir assertion.
// Exercise the real launcher with a fake child; filesystem order is not part of its contract.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { defaultTaskLauncher, type DetachedSpawn } from '../../../cli/tasks-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-B28FE35BB98427FAAD2F',
  title: 'Reproduce RECOVERY failure D556AFE7C6F0DB27EE52-231',
  async run(ctx) {
    let exit: ((code: number, signal: null) => void) | undefined;
    const spawn = ((_command, _args, _options) => {
      const handlers: Record<string, (...args: any[]) => void> = {};
      setTimeout(() => handlers.spawn?.(), 0);
      exit = (code, signal) => handlers.exit?.(code, signal);
      return { pid: 9, once: (event: string, fn: (...args: any[]) => void) => { handlers[event] = fn; }, removeListener: () => {}, unref: () => {} };
    }) as DetachedSpawn;
    const root = ctx.universeRoot;
    await defaultTaskLauncher(['harness', 'say', 'x'], undefined,
      { runId: 'run-scratch-running', launchId: 'tl-test', env: { ELANOUS_RUN_ID: 'run-scratch-running' } },
      { parentHost: null, stderrTempRoot: root, earlyExitWindowMs: 10, spawn });
    const dirs = readdirSync(root).filter(name => name.startsWith('tasks-cli-launch-'));
    const files = dirs.length === 1 ? readdirSync(join(root, dirs[0]!)).sort() : [];
    ctx.recorder.event('running-scratch', { dirs: dirs.length, files });
    if (dirs.length !== 1 || JSON.stringify(files) !== JSON.stringify(['.launcher-finished', 'run-scratch-running.stderr']))
      return simWorldFailure('running scratch mismatch', JSON.stringify(files));
    exit?.(0, null);
    const remaining = readdirSync(root).filter(name => name.startsWith('tasks-cli-launch-'));
    ctx.recorder.event('child-exit', { remaining: remaining.length });
    if (remaining.length !== 0) return simWorldFailure('scratch not removed', JSON.stringify(remaining));
    return { ok: true };
  },
}];
