// EVERY-ASIDE-ABILITY-HAS-OURS-REST-U1 — Every Aside ability has a row; a row without a green scene never shows yes
// Real production ledger (src/aside/ability-ledger.ts) against the real capability validator; no devices needed.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { ASIDE_ABILITY_LIST, asideAbilityRows, assertYesBackedByGreen } from '../../../aside/ability-ledger.js';
import { validateAsideTargets } from '../../../aside/remote-targets.js';

const OUR_GREEN_BROWSER_SCENE = 'ASIDE-DOES-WHAT-OURS-CANNOT-YET';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-U1',
    title: 'Every Aside ability has a row; a row without a green scene never shows yes',
    async run(ctx) {
      // 1) The ledger list is the production closed set, not a drifting copy.
      let validatorCapabilities: readonly string[];
      try {
        validatorCapabilities = validateAsideTargets([{ id: 'probe', host: 'probe.example', command: ['true'], capabilities: [...ASIDE_ABILITY_LIST] }])[0]!.capabilities;
      } catch (error) {
        return simWorldFailure('production validator refused the ledger ability list', String(error));
      }
      if (validatorCapabilities.join(',') !== ASIDE_ABILITY_LIST.join(',')) {
        return simWorldFailure('ability list drifted from the production closed set', JSON.stringify({ ledger: ASIDE_ABILITY_LIST, validator: validatorCapabilities }));
      }

      // 2) Every ability of the list has a row, and none of them shows yes before a scene is green.
      const plain = asideAbilityRows();
      if (plain.length !== ASIDE_ABILITY_LIST.length || plain.some((row, index) => row.ability !== ASIDE_ABILITY_LIST[index])) {
        return simWorldFailure('not every ability of the list has a row', JSON.stringify(plain));
      }
      const prematureYes = plain.filter((row) => row.shownAsYes);
      if (prematureYes.length > 0) {
        return simWorldFailure('a row without a green scene showed yes', JSON.stringify(prematureYes));
      }

      // 3) Our green browser scene backs exactly its own row; nothing strays.
      const proven = asideAbilityRows(new Set([OUR_GREEN_BROWSER_SCENE]));
      const browserRow = proven.find((row) => row.ability === 'browser');
      if (!browserRow || browserRow.oursScene !== OUR_GREEN_BROWSER_SCENE || !browserRow.green || !browserRow.shownAsYes) {
        return simWorldFailure('our green browser scene did not back the browser row', JSON.stringify(proven));
      }
      const strayed = proven.filter((row) => row.shownAsYes && row.oursScene !== OUR_GREEN_BROWSER_SCENE);
      if (strayed.length > 0) {
        return simWorldFailure('a row showed yes without its own green scene', JSON.stringify(strayed));
      }

      // 4) The render gate refuses a forged yes (a yes with no green scene never reaches a surface).
      try {
        assertYesBackedByGreen([{ name: 'repl', ability: 'repl', command: 'aside.repl', oursScene: null, green: false, shownAsYes: true }]);
        return simWorldFailure('render gate accepted a yes without a green scene', 'repl forged yes accepted');
      } catch {
        // refused as required
      }

      ctx.recorder.event('ability-ledger', { seed: ctx.seed, rows: proven.length, shownAsYes: proven.filter((row) => row.shownAsYes).length });
      ctx.recorder.event('simkit.metric', { rows: proven.length, shownAsYes: 1, greenScenes: 1 });
      return { ok: true };
    },
  },
];
