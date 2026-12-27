import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { heldFirstInstall, refusedFirstInstall } from './win-arm-python-walk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-ARM-PYTHON-STEP-WAITS',
  title: 'Windows on ARM first Python install waits for a held folder, but does not retry another refusal',
  async run(ctx) {
    try {
      await heldFirstInstall();
      ctx.recorder.event('windows.python.held-folder', { moved: true });
      await refusedFirstInstall();
      ctx.recorder.event('windows.python.other-refusal', { refused: true });
      // In a separate process, mutate just the sleep in the loaded product module.
      // A worker/setup error is not accepted as a successful mutation.
      const preload = fileURLToPath(new URL('./win-arm-python-no-wait-preload.ts', import.meta.url));
      const worker = fileURLToPath(new URL('./win-arm-python-no-wait-worker.ts', import.meta.url));
      const mutation = spawnSync(process.execPath, ['--preload', preload, worker], { encoding: 'utf8', timeout: 30_000 });
      const red = mutation.status === 1 && mutation.stderr.includes('WIN-ARM-WAIT-MUTATION: red AssertionError');
      ctx.recorder.event('windows.python.no-wait-mutation', { red });
      if (!red) return { ok: false, diff: `removing the retry wait did not turn the held-folder walk red: ${mutation.stderr} ${mutation.stdout}` };
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: `doctor --fix Python first install: ${String(error)}` };
    }
  },
}];
