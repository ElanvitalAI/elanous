import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64722-PROOF',
  title: 'Legacy desktop side panels remain toggleable',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const test = 'apps/pwa/src/components/cells/CellShell.rail.test.tsx';
    for (const name of ['desktop entrance: legacy files view hides and returns', 'desktop entrance: legacy work view hides and returns', 'modern desktop without a right panel hides the Chat toggle']) {
      const result = spawnSync(process.execPath, ['test', test, '-t', name], {
        cwd: root, encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot },
      });
      const output = (result.stdout ?? '') + (result.stderr ?? '');
      ctx.recorder.event('desktop.panel.test', { name, status: result.status, output });
      if (result.error || result.status !== 0 || !output.includes('0 fail') || !output.includes(`(pass) ${name}`)) {
        return { ok: false, diff: `${name}: ${result.error?.message ?? output}` };
      }
    }
    return { ok: true };
  },
}];
