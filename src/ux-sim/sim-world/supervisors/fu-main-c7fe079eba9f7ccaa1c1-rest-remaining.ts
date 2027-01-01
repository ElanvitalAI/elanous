import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-C7FE079EBA9F7CCAA1C1-REST-REMAINING',
  title: 'A failed publish remains stopped after prepare surgery',
  async run(ctx) {
    const test = 'src/release-loop/release-graph-quick-surgery.test.ts';
    const name = 'e2 surgery mark on prepare, then publish itself fails';
    const result = spawnSync(process.execPath, ['test', test, '-t', name], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      throw new Error(`release surgery scene failed: ${result.error?.message ?? output}`);
    }
    ctx.recorder.event('release-surgery-failed-publish', { test, passed: 1, failed: 0 });
    return { ok: true };
  },
}];
