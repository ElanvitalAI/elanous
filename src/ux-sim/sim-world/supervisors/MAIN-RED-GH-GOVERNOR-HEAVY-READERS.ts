import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as landBudget } from '../land/LAND-GRAPH-GH-CALL-BUDGET.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-GH-GOVERNOR-HEAVY-READERS',
  title: 'land-graph-cli.ts pr view calls stay inside named readers and gh-governor.test.ts passes with 0 failures',
  async run(ctx) {
    const budget = await landBudget.find(scene => scene.id === 'LAND-GRAPH-GH-CALL-BUDGET')!.run(ctx);
    if (!budget.ok) return budget;

    const repoRoot = resolve(import.meta.dir, '../../../..');
    const proc = spawnSync('bun', ['test', 'src/kit/gh-governor/gh-governor.test.ts'], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    const combined = `${proc.stdout ?? ''}\n${proc.stderr ?? ''}`;
    const passMatch = combined.match(/(\d+)\s+pass/);
    const failMatch = combined.match(/(\d+)\s+fail/);
    const passed = passMatch ? Number(passMatch[1]) : 0;
    const failed = failMatch ? Number(failMatch[1]) : -1;
    ctx.recorder.event('gh-governor.heavy-readers', {
      exitCode: proc.status,
      passed,
      failed,
    });
    if (proc.status !== 0 || failed !== 0 || passed <= 0) {
      return {
        ok: false,
        reason: `gh-governor.test.ts failed (exit=${proc.status}, pass=${passed}, fail=${failed})`,
        diff: combined.slice(-1200),
      };
    }
    return { ok: true };
  },
}];
