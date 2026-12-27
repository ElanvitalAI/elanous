import { readFileSync } from 'node:fs';
import { lintBehavior } from '../../elan-sim/behavior.js';
import { defaultScenes, exitCodeOf, runElanSimFile, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-DSP',
  title: 'DSP assignment is visible in the tick receipt',
  async run(ctx) {
    const file = 'src/ux-sim/elan-sim/scenes/dsp/ELAN-SIM-BIND-DSP.yaml';
    const run = () => runElanSimFile(file, 'dsp', { universeRoot: ctx.universeRoot });
    const first = await run();
    const second = await run();
    const actions = first.receipt?.ticks[0]?.actions.filter(action => action.row === 'assign') ?? [];
    if (first.receipt?.verdict !== 'pass' || actions.length !== 1 || actions[0]?.line !== 'assign:READY-0@HAND-0') {
      return { ok: false, diff: `Expected one assignment in receipt; got ${JSON.stringify(actions)}` };
    }
    if (JSON.stringify(first.receipt) !== JSON.stringify(second.receipt)) return { ok: false, diff: 'DSP receipt changed on replay' };
    const rows = [...lintBehavior(readFileSync('graphs/loop-agents/dsp/behavior.yaml', 'utf8'), 'dsp').keys()];
    const expectedRows = ['idle-hand-assign', 'queue-low-refill', 'kpi-ok-quiet'];
    if (!expectedRows.every(row => rows.includes(row))) {
      return { ok: false, diff: `Unexpected behavior rows: ${rows.join(', ')}` };
    }
    const files = defaultScenes('dsp').filter(path => path.endsWith('/DSP-NO-IDLE-ASSIGN.yaml') || path.endsWith('/DSP-IDLE-HAND-ASSIGN.yaml'));
    if (files.length !== 2) return { ok: false, diff: `Expected two behavior scenes, got ${files.length}` };
    const results = [];
    for (const path of files) results.push(await runElanSimFile(path, 'dsp', { universeRoot: ctx.universeRoot }));
    const checked = results.flatMap(result => result.receipt?.expect.filter(row => row.expect.kind === 'behavior' && row.pass).map(row => row.expect.row) ?? []);
    if (exitCodeOf(results) !== 0 || JSON.stringify(checked) !== JSON.stringify(['kpi-ok-quiet', 'idle-hand-assign', 'queue-low-refill'])) {
      return { ok: false, diff: `Behavior assertions failed: ${JSON.stringify(checked)}` };
    }
    const parsed = parseElanSimScene(readFileSync(files[1]!, 'utf8'));
    if (!parsed.scene) return { ok: false, diff: parsed.errors.join(' · ') };
    const unknown = await runElanSimScene({ ...parsed.scene, expect: [{ tick: 1, kind: 'behavior', row: 'unlisted-row' }] }, { universeRoot: ctx.universeRoot });
    if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) {
      return { ok: false, diff: 'Unlisted behavior row must be unresolved, not a pass' };
    }
    ctx.recorder.event('dsp.assignment', { count: actions.length, rows: checked });
    return { ok: true };
  },
}];
