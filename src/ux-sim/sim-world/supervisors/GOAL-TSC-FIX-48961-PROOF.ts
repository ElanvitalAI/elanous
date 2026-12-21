import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TSC-FIX-48961-PROOF',
  title: 'Bundle terminal preview without the optional native PTY',
  async run(ctx) {
    const entry = join(import.meta.dir, '../../../preview/terminal.ts');
    // Simulate an install without node-pty even on a fully provisioned worker.
    const build = await Bun.build({
      entrypoints: [entry], target: 'bun', throw: false,
      plugins: [{
        name: 'missing-optional-pty',
        setup(builder) {
          builder.onLoad({ filter: /preview\/terminal\.ts$/ }, ({ path }) => ({
            loader: 'ts',
            contents: readFileSync(path, 'utf8').replaceAll('node-pty', 'sim-missing-node-pty'),
          }));
        },
      }],
    });
    ctx.recorder.event('bundle-without-pty', { success: build.success });
    if (!build.success) return simWorldFailure(build.logs.map(String).join('\n'));
    return { ok: true };
  },
}];
