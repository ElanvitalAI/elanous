import { join } from 'node:path';
import { createRecipeStore, runWithRecipe, type ScreenElement, type ScreenLayer } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// C1/U1: synthetic screens enter the real recipe runner and its file-backed reaction ledger.
// E2–E7: process lifecycle is n/a; this scene starts no processes.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL-PROOF',
  title: 'Each recipe step records why its API, DOM, accessibility or pixel layer was selected',
  async run(ctx) {
    const order: ScreenLayer[] = ['api', 'dom', 'ax', 'pixel'];
    const reason = 'First available layer in API > DOM > accessibility > pixel order; last painted within that layer';
    for (const [index, layer] of order.entries()) {
      const store = createRecipeStore(join(ctx.universeRoot, layer), 'synthetic-recipe-key');
      let missing = false;
      let calls = 0;
      const performed: string[] = [];
      const candidates = order.slice(index);
      // Lower-priority layers are painted later; layer precedence must still win.
      const elements: ScreenElement[] = candidates.map(l => ({ layer: l, role: 'textbox', name: 'Input', box: { x: 0, y: 0, w: 20, h: 20 } }));
      const deps = {
        store, scenario: ctx.scenarioId, now: () => 0,
        driver: {
          mode: 'dry-run',
          async observe() { return { app: 'Fixture', title: 'Form', elements: missing ? [] : elements }; },
          async perform(_line: string, step: { target: { layer: string } }) { performed.push(step.target.layer); },
        },
        async planner() { calls++;
          return missing ? { ok: false as const, reason: 'Target missing' }
            : { ok: true as const, lines: ['click 10 10', 'type sample'] };
        },
      };
      const request = { goal: 'Fill the field', target_app: 'Fixture' };
      const first = await runWithRecipe(request, deps);
      const second = await runWithRecipe(request, deps);
      const [record, replay] = store.reactions();
      const expected = (phase: 'record' | 'replay') => [
        { step: 1, phase, selected: layer, candidates, reason },
        { step: 2, phase, selected: layer, candidates: phase === 'record' ? [layer] : candidates,
          reason: phase === 'record' ? 'Typing retains the layer of the preceding focused target' : reason },
      ];
      if (first.outcome !== 'done' || second.path !== 'recipe' || second.outcome !== 'done' || calls !== 1
        || performed.join(',') !== [layer, layer, layer, layer].join(',')
        || JSON.stringify(record?.layerDecisions) !== JSON.stringify(expected('record'))
        || JSON.stringify(replay?.layerDecisions) !== JSON.stringify(expected('replay'))) {
        return simWorldFailure(JSON.stringify({ first, second, performed, record, replay }), `Missing or incorrect ${layer} selection evidence`);
      }
      missing = true;
      const stopped = await runWithRecipe(request, deps);
      const blocked = store.reactions().at(-1)?.layerDecisions;
      if (stopped.outcome !== 'failed' || performed.length !== 4 || JSON.stringify(blocked) !== JSON.stringify([
        { step: 1, phase: 'replay', selected: null, candidates: [], reason: 'target missing' },
      ])) return simWorldFailure(JSON.stringify({ stopped, blocked }), 'Missing target must leave a blocked selection row');
      ctx.recorder.event('rtcu.layer-decisions', { layer, record: record!.layerDecisions, replay: replay!.layerDecisions, blocked });
    }
    return { ok: true };
  },
}];
