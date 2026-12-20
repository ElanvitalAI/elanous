import { readFileSync } from 'node:fs';
import { defaultScenes, exitCodeOf, renderElanSim, runElanSimFile, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-GATE-DESK',
  title: 'GATE-DESK 기본 행동 기대표 및 미정·기대 실패 경계',
  async run(ctx) {
    const agent = 'gate-desk';
    const files = defaultScenes(agent);
    const options = { universeRoot: ctx.universeRoot };
    const results = [];
    for (const file of files) results.push(await runElanSimFile(file, agent, options));
    const rows = results.map(result => result.receipt?.expect.find(entry => entry.expect.kind === 'behavior')?.expect.row);
    const expected = ['idle-scale-in', 'room-zero-scale-out', 'budget-card'];
    if (exitCodeOf(results) !== 0 || results.some(result => result.receipt?.verdict !== 'pass' || result.receipt.lint?.ok !== true)
      || JSON.stringify(rows) !== JSON.stringify(expected)) {
      return { ok: false, diff: `GATE-DESK default rows: ${rows.join(', ')}\n${renderElanSim(results)}` };
    }
    for (const [index, file] of files.entries()) {
      const replay = await runElanSimFile(file, agent, options);
      if (JSON.stringify(results[index]!.receipt) !== JSON.stringify(replay.receipt)) {
        return { ok: false, diff: `Non-deterministic receipt for ${rows[index]}` };
      }
    }

    const file = files[0]!;
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
    if (!parsed.scene) return { ok: false, diff: parsed.errors.join(' · ') };
    const scene = parsed.scene;
    // Ask for the scale-out row in a quiet world. Its predicate must remain unresolved.
    const unknown = await runElanSimScene({
      ...scene, expect: [{ tick: 1, kind: 'behavior', row: expected[1] }],
    }, options);
    if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) {
      return { ok: false, diff: 'A situation without an applicable row must report 미정 without counting a pass' };
    }
    const wrong = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'acted', count: 1 }] }, options);
    if (wrong.totals.expectFail !== 1 || exitCodeOf([{ file, receipt: wrong, errors: [] }]) !== 1) {
      return { ok: false, diff: 'One wrong expectation must produce exit code 1' };
    }
    ctx.recorder.event('elan-sim.gate-desk', {
      rows, digests: results.map(result => result.receipt?.digest),
      unresolved: unknown.expect[0]?.why, wrongExpectationRc: exitCodeOf([{ file, receipt: wrong, errors: [] }]),
    });
    return { ok: true };
  },
}];
