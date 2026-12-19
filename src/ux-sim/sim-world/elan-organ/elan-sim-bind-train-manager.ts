// ELAN-SIM-BIND-TRAIN-MANAGER — run the shipped scene, then break only the ledger device.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runElanSimScene } from '../../elan-sim/run.js';
import { parseElanSimScene } from '../../elan-sim/scene.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELAN-SIM-BIND-TRAIN-MANAGER',
    title: 'Train manager measures landing churn and takes no action on ledger failure',
    async run(ctx) {
      const file = join(import.meta.dir, '../../elan-sim/scenes/train-manager/TRAIN-MANAGER-LANDING.yaml');
      const { scene, errors } = parseElanSimScene(readFileSync(file, 'utf8'), file);
      if (!scene || !Array.isArray(scene.world?.ledger) || scene.world.ledger.length !== 20)
        return simWorldFailure(errors.join('\n'), 'Expected a 20-row landing ledger');
      const opts = { universeRoot: ctx.universeRoot };
      const normal = await runElanSimScene(scene, opts);
      const first = normal.ticks[0];
      ctx.recorder.event('landing', { tick: first });
      if (normal.verdict !== 'pass' || normal.kind !== 'train-manager.observe' || normal.ticks.length !== 1 ||
          first?.kpi.name !== 'hot_file_churn_refusals' || first.kpi.value !== 2 || first.kpi.ok !== false)
        return simWorldFailure(JSON.stringify(normal), 'Expected two recent conflicts and one pin proposal');

      const failed = await runElanSimScene({
        ...scene, world: { ...scene.world, ledger: 'unreadable' },
        expect: [{ tick: 1, kind: 'acted', none: true }],
      }, opts);
      const tick = failed.ticks[0];
      ctx.recorder.event('unreadable', { tick });
      if (failed.verdict !== 'pass' || !tick?.woke || tick.kpi.value !== null || tick.kpi.ok !== null ||
          tick.actions.length !== 0 || tick.events.length !== 0)
        return simWorldFailure(JSON.stringify(failed), 'Expected unknown KPI and zero actions on ledger read failure');
      return { ok: true };
    },
  },
];
