import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/mss/logging/horizon-watch.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-TESTS-HORIZON-WATCH-PROOF',
  title: 'Horizon watch tests read old and Weave graph files',
  async run(ctx) {
    for (const name of ['hourly TC graph is readable in old form', 'hourly TC graph is readable in weave form', '']) {
      const result = spawnSync(process.execPath, ['test', file, ...(name ? ['-t', name] : [])], {
        cwd: root, encoding: 'utf8', timeout: 120_000,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('horizon-watch.test', { name: name || 'full', status: result.status, output });
      if (result.status !== 0 || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output))
        return simWorldFailure(`horizon-watch test failed: ${name || 'full'}`, output);
    }
    return { ok: true };
  },
}];
