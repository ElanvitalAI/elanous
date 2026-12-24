// Exercise the shipped behavior declarations and real agent tick in the test universe.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { behaviorConfig, lintBehavior } from '../../elan-sim/behavior.js';
import { REPO_ROOT } from '../../elan-sim/policy.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { runElanSimScene } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-BEHAVIOR-TABLE',
  title: 'HQ behavior table rows and unresolved situations',
  async run(ctx) {
    const cases = [
      ['brd', 'BRD-KPI-OK-QUIET.yaml', 'kpi-ok-quiet'],
      ['dsp', 'DSP-READY.yaml', 'idle-ready-acts'],
      ['train-manager', 'quiet.yaml', 'lane-empty-quiet'],
    ] as const;
    let linted = 0;
    for (const [agent, name, row] of cases) {
      const dir = join(REPO_ROOT, 'graphs/loop-agents', agent);
      const config = behaviorConfig(dir);
      if (!config || !config.scenes.includes(join(dir, name))) return simWorldFailure(agent, 'Scene must be registered');
      const testDir = join(ctx.universeRoot, 'behavior-tables', agent);
      mkdirSync(testDir, { recursive: true });
      const table = join(testDir, 'behavior.yaml');
      copyFileSync(config.behavior, table);
      if (!lintBehavior(readFileSync(table, 'utf8'), agent).has(row)) return simWorldFailure(agent, 'Expected lint-clean behavior row');
      linted++;
      const parsed = parseElanSimScene(readFileSync(join(dir, name), 'utf8'), name);
      if (!parsed.scene || !parsed.scene.expect.some(e => e.kind === 'behavior' && e.row === row)) return simWorldFailure(agent, 'Scene must reference its behavior row');
      const opts = { universeRoot: ctx.universeRoot };
      const receipt = await runElanSimScene(parsed.scene, opts);
      if (receipt.verdict !== 'pass' || receipt.lint?.ok !== true || !receipt.expect.some(e => e.expect.row === row && e.pass)) return simWorldFailure(JSON.stringify(receipt), 'Real tick must satisfy the referenced row');
      const unknown = await runElanSimScene({ ...parsed.scene, expect: [{ tick: 1, kind: 'behavior', row: 'unlisted-row' }] }, opts);
      if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) return simWorldFailure(agent, 'An unlisted row must be unresolved, not a pass');
      ctx.recorder.event('behavior-table', { agent, row, verdict: receipt.verdict });
    }
    if (linted !== 3) return simWorldFailure(String(linted), 'Three test universe tables must pass lint');
    return { ok: true };
  },
}];
