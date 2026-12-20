// GOAL-RTCU-RECIPE-TAIL-ALIGN-FU-PROOF — desktop-world proof for the cell RTCU-RECIPE-TAIL-ALIGN-FU.
// The recipe-tail alignment contract landed on main (#47651): a re-plan's returned lines pass trimToTail first, so an
// explicit `recipe:tail:N` tail keeps the recorded steps it names (the repeated Next survives), a `recipe:restate:N`
// prefix is accepted only when every step id hits the recorded prefix, and ambiguous ids (untagged, duplicated,
// completed, mixed, wrong prefix) execute zero new steps. This scene is the desktop-world twin of the ops scene
// `ops/RTCU-RECIPE-TAIL-ALIGN-FU` with the same case matrix; the real modules run (computer-use-recipe.ts ·
// computer-use.ts) and only the app and the brain's lines are synthetic.
import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import { createRecipeStore, plannerFromProvider, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scene = 'GOAL-RTCU-RECIPE-TAIL-ALIGN-FU-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Desktop recipe replay: explicit tails keep the repeated Next, verified restatements pass, ambiguous plans execute nothing',
  async run(ctx) {
    const { host, session } = fakeBrain();
    const planner = plannerFromProvider(createComputerUseProvider(host), { graphId: scene, runId: `${scene}-${ctx.seed}`, nodeId: scene });
    const store = createRecipeStore(join(ctx.universeRoot, 'wizard-desktop'), 'fixture-only');
    const cases = [
      ['untagged', ['a', 'b'], false],
      ['duplicate', ['recipe:tail:2', 'recipe:tail:2'], false],
      ['completed', ['recipe:tail:1', 'recipe:tail:2'], false],
      ['mixed', ['recipe:tail:2', 'recipe:restate:3'], false],
      ['wrong prefix', ['recipe:restate:1', 'recipe:restate:2'], false],
      ['restated', ['recipe:restate:1', 'recipe:restate:2', 'recipe:restate:3'], true],
      ['tail', ['recipe:tail:2', 'recipe:tail:3'], true],
    ] as const;
    for (const [goal, ids, accepted] of cases) {
      const clicks: string[] = [];
      let recording = true;
      const finalCheck = goal === 'restated';
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          const page = clicks.length;
          const names = recording && page ? ['Finish'] : ['Next', 'Delete'];
          return { app: 'FixtureApp', title: recording && page ? 'Old' : `Page ${page + 1}`,
            elements: names.map((name, i) => ({ layer: 'ax', role: 'button', name, box: { x: 0, y: i * 20, w: 10, h: 10 } })) };
        },
        async perform(_, step) { clicks.push(step.target.name); },
      };
      session.commands = async () => {
        const commands = recording ? (finalCheck ? ['a'] : ['a', 'b']) : ids;
        return [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1,
          data: { cmds: commands.map((cmd_id, i) => ({ cmd_id, mode: 'dry-run',
            line: !recording && (i === commands.length - 1 || goal === 'wrong prefix') ? 'click 5 25' : 'click 5 5' })) } }];
      };
      const confirmations: string[] = [];
      const run = () => runWithRecipe({ goal, target_app: 'FixtureApp', irreversible: ['Delete'] }, {
        store, planner, driver, now: () => 0, scenario: scene,
        async confirm(step) { confirmations.push(step.target.name); return true; },
      });
      const first = await run();
      if (!first.recipeSaved) return simWorldFailure(`Recording failed: ${first.reason}`);
      recording = false;
      clicks.length = 0;
      const result = await run();
      const observed = [result.outcome, result.mismatch?.at, clicks, confirmations, result.recipeSaved];
      const expected = accepted ? ['done', 1, ['Next', 'Next', 'Delete'], ['Delete'], true] : ['failed', 1, ['Next'], [], false];
      ctx.recorder.event('recipe.alignment', { goal, observed, expected, reason: result.reason });
      if (JSON.stringify(observed) !== JSON.stringify(expected))
        return simWorldFailure(`${goal}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(observed)} (${result.reason})`);
    }
    return { ok: true };
  },
}];
