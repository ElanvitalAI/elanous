import { fleetRepair, fleetRepairPush } from '../../../kit/fleet-conductor/light-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66508-PROOF',
  title: 'Program starter stays guarded while screen repair remains available',
  async run(ctx) {
    const starter = 'apps/desktop/src/browser-toolbar-width-harness.ts';
    const screen = 'apps/desktop/src/shell/side-list.ts';
    const part = 'src/part.ts';
    const kept = fleetRepair([screen, starter]);
    const allowed = fleetRepair([screen, part]);
    const widened = fleetRepairPush([screen, part, 'src/extra.test.ts'], [screen, part]);
    const result = { starterKept: kept.kept?.includes(starter) === true, allowed, widenedKept: widened.kept?.includes('src/extra.test.ts') === true };
    ctx.recorder.event('guarded-repair', result);
    if (JSON.stringify(result) !== '{"starterKept":true,"allowed":{"kept":null,"guarded":["apps/desktop/src/shell/side-list.ts"]},"widenedKept":true}')
      return simWorldFailure('Starter must remain kept without weakening screen and push rules', JSON.stringify(result));
    return { ok: true };
  },
}];
