import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRecipeStore } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import * as installerWalk from '../../../office-qa/installer-walk.js';
import type { OfficeClone, OfficeRecipe, WalkRow } from '../../../office-qa/installer-walk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49968-2',
  title: 'Unused internal helpers officeRecipes and walkOfficeClone are not exported',
  async run(ctx) {
    try {
      assert.equal('officeRecipes' in installerWalk, false, 'officeRecipes must not be exported');
      assert.equal('walkOfficeClone' in installerWalk, false, 'walkOfficeClone must not be exported');
      assert.equal(typeof installerWalk.runOfficeQaFarm, 'function');

      const rows: WalkRow[] = [];
      const store = createRecipeStore(join(ctx.universeRoot, 'port-check'), 'synthetic-signing-key');
      let position = 0;
      const clone: OfficeClone = {
        handle: 'port-check',
        targetApp: 'Fixture',
        stopped: () => false,
        secureDesktop: async () => false,
        verdict: async () => 'allow',
        capture: async (recipe, step) => `port-check/${recipe}/${step}`,
        feedReady: async () => true,
        wait: async () => {},
        emit: async row => { rows.push(row); },
        deps(recipe: OfficeRecipe) {
          position = 0;
          return {
            store,
            now: () => 0,
            scenario: `port-check/${recipe}`,
            planner: async () => ({ ok: true, lines: ['click 5 5'] }),
            driver: {
              mode: 'dry-run',
              async observe() {
                return {
                  app: 'Fixture',
                  title: position === 1 ? 'Complete' : 'Setup',
                  elements: position === 1
                    ? []
                    : [{ layer: 'api' as const, role: 'button', name: `${recipe}-${position}`, box: { x: 0, y: 0, w: 10, h: 10 } }],
                };
              },
              async perform() { position++; },
            },
          };
        },
      };

      const [results] = await installerWalk.runOfficeQaFarm([clone]);
      assert.equal(results?.length, 3);
      assert.ok(results?.every(r => r.reason === 'done'));
      ctx.recorder.event('office-qa.public-port', { exportedKeys: Object.keys(installerWalk).sort() });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
