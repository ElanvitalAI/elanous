// Exercise the actual rail pin assertions, once for each graph representation.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-PIN-BOTH-FORMS-PROOF',
  title: 'Rail pin tests read both graph forms',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const errors: string[] = [];
    for (const name of [
      'graphs/ops/rail.yaml old-form parses cleanly and routes install',
      'graphs/ops/rail.yaml Weave parses cleanly and routes install',
    ]) {
      const result = spawnSync(process.execPath, ['test', '--test-name-pattern', name, 'scripts/ops/rail-pin-scripts.test.ts'], { cwd: repo, encoding: 'utf8', timeout: 30000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      ctx.recorder.event('rail-pin-test', { name, status: result.status, output });
      if (result.status !== 0 || !output.includes('1 pass') || !output.includes('0 fail')) errors.push(`${name}: ${result.error?.message ?? output}`);
    }
    if (errors.length) return { ok: false, diff: errors.join('\n'), reason: 'rail pin focused tests did not pass in both forms' };
    return { ok: true };
  },
}];
