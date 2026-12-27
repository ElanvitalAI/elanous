// PROMISE-KEPT-RTCU-REACTION-BENCH-1V2 — The code does what RTCU-REACTION-BENCH-1V2 promised
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createRecipeStore, runWithRecipe,
  type RecipeDriver, type RecipePlanner, type RecipeRunDeps, type ScreenView,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { renderReactionBench } from '../../../graph-runner/capability-providers/reaction-bench.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as originalBench } from './rtcu-reaction-bench-1v2.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-RTCU-REACTION-BENCH-1V2',
    title: 'The code does what RTCU-REACTION-BENCH-1V2 promised',
    async run(ctx) {
      const failures: string[] = [];
      const check = (part: string, condition: boolean, expected: unknown, observed: unknown) => {
        if (!condition) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };

      const dir = join(ctx.universeRoot, 'promise-kept-bench');
      const store = createRecipeStore(dir, randomBytes(32).toString('hex'));
      const request = { goal: 'Export the note', target_app: 'Fixture notes' };
      let clock = 0, state = 0, blocked = false;
      const view = (): ScreenView => ({
        app: request.target_app,
        title: blocked ? 'Unexpected popup' : `Stage ${state}`,
        elements: state === 2 || blocked ? [] : [{
          layer: 'ax', role: 'menuitem', name: state === 0 ? 'Export' : 'Save',
          box: { x: ctx.seed, y: 0, w: 10, h: 10 },
        }],
      });
      const driver: RecipeDriver = {
        mode: 'dry-run',
        async observe() { clock += 3; return view(); },
        async perform() { clock += 7; state++; },
      };
      const planner: RecipePlanner = async () => {
        clock += 100;
        if (blocked) return { ok: false, reason: 'Inspect the changed screen before retrying.' };
        return { ok: true, lines: [`click ${ctx.seed + 5} 5`, `click ${ctx.seed + 5} 5`] };
      };
      const windows = { runId: ctx.scenarioId } as NonNullable<RecipeRunDeps['windows']>;
      const run = () => runWithRecipe(request, { store, driver, planner, now: () => clock, scenario: ctx.scenarioId, windows });

      const first = await run();
      state = 0;
      const second = await run();

      const rows = store.reactions();
      const savedTable = readFileSync(join(dir, 'reaction-bench.md'), 'utf8');
      const expectedFirstRow = `| ${ctx.scenarioId} | 1 | model | 100 | 9 | 14 | 123 | 1 | 0 | 0 | 100% (1/1) | No supported API promotion; screen steps retained. | — |`;
      const expectedSecondRow = `| ${ctx.scenarioId} | 2 | recipe | 0 | 9 | 14 | 23 | 0 | 0 | 0 | 100% (1/1) | No supported API promotion; screen steps retained. | — |`;

      // C1: 1st vs 2nd run bench table with stage latency, measured wrongTargets, completion, LLM 0 column, fallback reason
      check('C1 runs done', first.outcome === 'done' && second.outcome === 'done' && first.modelCalls === 1 && second.modelCalls === 0,
        'done with 1 then 0 modelCalls', { first: first.outcome, second: second.outcome, calls: [first.modelCalls, second.modelCalls] });
      check('C1 saved table rows', savedTable.includes(expectedFirstRow) && savedTable.includes(expectedSecondRow),
        [expectedFirstRow, expectedSecondRow], savedTable);
      check('C1 no unmeasured in saved table', !savedTable.includes('unmeasured'), 'no unmeasured cells', savedTable);

      // U1: wrongTargets measured and passed from runWithRecipe into ReactionRow, independent of mismatches
      check('U1 wrongTargets on rows', rows.length === 2 && rows[0]!.wrongTargets === 0 && rows[1]!.wrongTargets === 0,
        [0, 0], rows.map(r => r.wrongTargets));
      state = 0;
      blocked = true;
      await run();
      const mismatchRow = store.reactions().at(-1);
      check('U1 wrongTargets independent of mismatches', mismatchRow?.mismatches === 1 && mismatchRow?.wrongTargets === 0,
        { mismatches: 1, wrongTargets: 0 }, { mismatches: mismatchRow?.mismatches, wrongTargets: mismatchRow?.wrongTargets });

      // Legacy rows without wrongTargets still render 'unmeasured'
      const legacyTable = renderReactionBench([{
        scenario: 'legacy', key: 'legacy', attempt: 1, path: 'model',
        modelCalls: 1, ms: 10, revision: 1, outcome: 'failed',
      }]);
      check('U1 legacy unmeasured preserved', legacyTable.includes('| legacy | 1 | model | unmeasured | unmeasured | unmeasured | 10 | 1 | unmeasured | unmeasured | 0% (0/1) |'),
        'legacy row unmeasured', legacyTable);

      // E1: Everything desktop/RTCU-REACTION-BENCH-1V2 checks today still holds
      let originalOutcome = 'pass';
      try {
        const original = await originalBench[0]!.run(ctx);
        if (!original.ok) originalOutcome = original.diff;
      } catch (error) {
        originalOutcome = String(error).replace(/[\r\n]+/g, ' ');
      }
      check('E1 original RTCU-REACTION-BENCH-1V2', originalOutcome === 'pass', 'pass', originalOutcome);

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: first.outcome === 'done' && second.outcome === 'done' ? 2 : 0, calls: first.modelCalls + second.modelCalls, timeMs: clock });
      ctx.recorder.event('promise-kept.rtcu-reaction-bench-1v2', {
        rows: rows.length,
        wrongTargets: rows.map(r => r.wrongTargets),
        secondModelCalls: second.modelCalls,
      });

      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    },
  },
];
