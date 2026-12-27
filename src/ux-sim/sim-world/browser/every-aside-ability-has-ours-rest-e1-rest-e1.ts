// EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1-REST-E1 — E1: remaining piece of EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1
// Drives the real aside ability ledger (src/aside/ability-ledger.ts) and target validator (src/aside/remote-targets.ts)
// plus the already-delivered EVERY-ASIDE-ABILITY-HAS-OURS-REST-U1 scenario to verify C1, E1, and U1 with literal checks.
import assert from 'node:assert/strict';
import { ASIDE_ABILITY_LIST, asideAbilityRows, assertYesBackedByGreen } from '../../../aside/ability-ledger.js';
import { validateAsideTargets } from '../../../aside/remote-targets.js';
import { simWorldScenarios as deliveredU1 } from './every-aside-ability-has-ours-rest-u1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OUR_GREEN_BROWSER_SCENE = 'ASIDE-DOES-WHAT-OURS-CANNOT-YET';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1-REST-E1',
    title: 'E1: remaining piece of EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1',
    async run(ctx) {
      try {
        // C1: the piece of EVERY-ASIDE-ABILITY-HAS-OURS already delivered stays as it is when E1 is added
        assert.deepEqual([...ASIDE_ABILITY_LIST], ['browser', 'repl', 'selection']);
        const validated = validateAsideTargets([
          { id: 'probe', host: 'probe.example', command: ['true'], capabilities: [...ASIDE_ABILITY_LIST] },
        ]);
        assert.deepEqual(validated[0]!.capabilities, ['browser', 'repl', 'selection']);

        const plainRows = asideAbilityRows();
        assert.deepEqual(plainRows, [
          { ability: 'browser', oursScene: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET', green: false, shownAsYes: false },
          { ability: 'repl', oursScene: null, green: false, shownAsYes: false },
          { ability: 'selection', oursScene: null, green: false, shownAsYes: false },
        ]);

        const deliveredRows = asideAbilityRows(new Set([OUR_GREEN_BROWSER_SCENE]));
        assert.deepEqual(deliveredRows, [
          { ability: 'browser', oursScene: 'ASIDE-DOES-WHAT-OURS-CANNOT-YET', green: true, shownAsYes: true },
          { ability: 'repl', oursScene: null, green: false, shownAsYes: false },
          { ability: 'selection', oursScene: null, green: false, shownAsYes: false },
        ]);
        assert.doesNotThrow(() => assertYesBackedByGreen(deliveredRows));

        const deliveredU1Result = await deliveredU1[0]!.run(ctx);
        assert.equal(deliveredU1Result.ok, true);

        // E1: edges, repeated/isolated reads, unrelated scene names, and forged-yes refusal stay pinned
        const unrelatedOnlyRows = asideAbilityRows(
          new Set(['', 'unknown', 'repl', 'selection', 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1', 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1-REST-E1']),
        );
        assert.deepEqual(unrelatedOnlyRows.map((row) => row.shownAsYes), [false, false, false]);

        const firstRead = asideAbilityRows(new Set([OUR_GREEN_BROWSER_SCENE]));
        const secondRead = asideAbilityRows(new Set());
        assert.equal(firstRead[0]!.shownAsYes, true);
        assert.equal(secondRead[0]!.shownAsYes, false);

        assert.throws(
          () => assertYesBackedByGreen([{ ability: 'repl', oursScene: null, green: false, shownAsYes: true }]),
          /ability repl shows yes without a green scene/,
        );
        assert.throws(
          () => assertYesBackedByGreen([{ ability: 'selection', oursScene: 'NOT-GREEN-ANYWHERE', green: false, shownAsYes: true }]),
          /ability selection shows yes without a green scene/,
        );

        // U1: synthetic input in the test universe at the real entry points
        const syntheticGreenScenes = new Set<string>([
          OUR_GREEN_BROWSER_SCENE,
          `SYNTHETIC-E1-SEED-${ctx.seed}`,
          'EVERY-ASIDE-ABILITY-HAS-OURS-REST-E1-REST-E1',
          '',
        ]);
        const syntheticRows = asideAbilityRows(syntheticGreenScenes);
        assert.deepEqual(syntheticRows.filter((row) => row.shownAsYes).map((row) => row.ability), ['browser']);
        assert.doesNotThrow(() => assertYesBackedByGreen(syntheticRows));
        assert.throws(
          () =>
            validateAsideTargets([
              { id: `synth-${ctx.seed}`, host: 'synth.example', command: ['true'], capabilities: ['browser', `unknown-${ctx.seed}`] },
            ]),
          /capabilities is invalid/,
        );

        ctx.recorder.event('ability-ledger.e1', {
          seed: ctx.seed,
          rows: syntheticRows.length,
          shownAsYes: syntheticRows.filter((row) => row.shownAsYes).length,
          deliveredU1Ok: deliveredU1Result.ok,
        });
        ctx.recorder.event('simkit.metric', { rows: syntheticRows.length, shownAsYes: 1, greenScenes: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error), String(error));
      }
    },
  },
];
