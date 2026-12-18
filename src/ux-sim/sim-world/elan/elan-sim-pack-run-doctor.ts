import { readFileSync } from 'node:fs';
import { exitCodeOf, registeredScenes, renderElanSim, runElanSimScene } from '../../elan-sim/run.js';
import { behaviorRowId } from '../../elan-sim/run-doctor-behavior.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-PACK-RUN-DOCTOR',
  title: 'RUN-DOCTOR behavior table, synthetic tick, and failing expectation edges',
  async run(ctx) {
    const files = registeredScenes('run-doctor');
    const rows = new Set(['capsules-zero-diagnose', 'healthy-quiet', 'stalled-hand-revive']);
    for (const file of files) {
      const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
      if (!parsed.scene) return { ok: false, diff: parsed.errors.join(' · ') };
      const scene = parsed.scene;
      const row = behaviorRowId(scene);
      if (!row || !rows.delete(row)) return { ok: false, diff: `unexpected behavior row: ${row}` };
      const receipt = await runElanSimScene(scene);
      if (receipt.verdict !== 'pass' || receipt.kind !== 'run-doctor.observe' || !receipt.lint?.ok) {
        return { ok: false, diff: renderElanSim([{ file, receipt, errors: [] }]) };
      }
      const replay = await runElanSimScene(scene);
      if (JSON.stringify(receipt) !== JSON.stringify(replay)) return { ok: false, diff: `nondeterministic receipt: ${scene.id}` };
      ctx.recorder.event('elan-sim.receipt', { scene: scene.id, row, digest: receipt.digest });

      if (row === 'healthy-quiet') {
        const unmatched = await runElanSimScene({
          ...scene,
          ticks: scene.ticks.map(tick => ({ ...tick, measures: {} })),
        });
        if (unmatched.verdict !== 'fail' || !unmatched.reason?.includes('Undefined')) {
          return { ok: false, diff: `expected undefined behavior for missing facts: ${unmatched.verdict} ${unmatched.reason}` };
        }
        const wrong = await runElanSimScene({
          ...scene,
          expect: [...scene.expect, { tick: null, kind: 'acted', count: 1 }],
        });
        if (exitCodeOf([{ file, receipt: wrong, errors: [] }]) !== 1 ||
            wrong.expect.filter(result => !result.pass).length !== 1) {
          return { ok: false, diff: renderElanSim([{ file, receipt: wrong, errors: [] }]) };
        }
        // a RUN-DOCTOR scene that names no behavior row is undefined — `tick-stop none` alone never passes
        const { behavior: _row, ...worldWithoutRow } = scene.world ?? {};
        const rowless = await runElanSimScene({ ...scene, world: worldWithoutRow });
        if (rowless.verdict !== 'fail' || !rowless.reason?.includes('names no world.behavior row')) {
          return { ok: false, diff: `expected undefined behavior for a rowless scene: ${rowless.verdict} ${rowless.reason}` };
        }
        ctx.recorder.event('elan-sim.edges', { unmatched: unmatched.reason, rowless: rowless.reason, wrongExpectationRc: 1 });
      }
    }
    return rows.size ? { ok: false, diff: `missing scenes: ${[...rows].join(', ')}` } : { ok: true };
  },
}];
