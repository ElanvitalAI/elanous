import { readFileSync } from 'node:fs';
import { defaultScenes, exitCodeOf, renderElanSim, runElanSimFile, runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-BRD',
  title: 'BRD 기본 행동 기대표 및 미정·기대 실패 경계',
  async run(ctx) {
    const agent = 'brd';
    const files = defaultScenes(agent);
    const results = [];
    for (const file of files) results.push(await runElanSimFile(file, agent));
    const rows = results.map(result => result.receipt?.expect.find(entry => entry.expect.kind === 'behavior')?.expect.row);
    const expected = ['kpi-ok-quiet', 'flow-miss-acts', 'deny-list-card'];
    if (exitCodeOf(results) !== 0 || results.some(result => result.receipt?.verdict !== 'pass' || result.receipt.lint?.ok !== true)
      || JSON.stringify(rows) !== JSON.stringify(expected)) {
      return { ok: false, diff: `BRD default rows: ${rows.join(', ')}\n${renderElanSim(results)}` };
    }
    for (const [index, file] of files.entries()) {
      const replay = await runElanSimFile(file, agent);
      if (JSON.stringify(results[index]!.receipt) !== JSON.stringify(replay.receipt)) {
        return { ok: false, diff: `Non-deterministic receipt for ${rows[index]}` };
      }
    }

    const file = files[0]!;
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
    if (!parsed.scene) return { ok: false, diff: parsed.errors.join(' · ') };
    const scene = parsed.scene;
    const unknown = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'behavior', row: 'unlisted-row' }] });
    if (unknown.verdict !== 'fail' || unknown.totals.expectPass !== 0 || !unknown.expect[0]?.why.includes('미정')) {
      return { ok: false, diff: 'An unlisted row must report 미정 without counting a pass' };
    }
    const wrong = await runElanSimScene({ ...scene, expect: [{ tick: 1, kind: 'acted', count: 1 }] });
    if (wrong.totals.expectFail !== 1 || exitCodeOf([{ file, receipt: wrong, errors: [] }]) !== 1) {
      return { ok: false, diff: 'One wrong expectation must produce exit code 1' };
    }
    ctx.recorder.event('elan-sim.brd', { rows, digests: results.map(result => result.receipt?.digest) });
    return { ok: true };
  },
}];
