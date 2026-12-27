// EVERY-ASIDE-ABILITY-HAS-OURS-REST-C2-REST-E1 — Preserve delivered Aside ability ledger invariants when C2 scenes are added
// Real production ledger (src/aside/ability-ledger.ts) + delivered U1 scenario against real capability validator.
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { ASIDE_ABILITY_LIST, asideAbilityRows, assertYesBackedByGreen } from '../../../aside/ability-ledger.js';
import { validateAsideTargets } from '../../../aside/remote-targets.js';
import { simWorldScenarios as deliveredU1 } from './every-aside-ability-has-ours-rest-u1.js';

const EXPECTED_ABILITIES = ['browser', 'repl', 'selection'] as const;
const OUR_GREEN_BROWSER_SCENE = 'ASIDE-DOES-WHAT-OURS-CANNOT-YET';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-C2-REST-E1',
    title: 'Preserve delivered Aside ability ledger invariants when C2 scenes are added',
    async run(ctx) {
      // C1: The delivered U1 scenario remains green end-to-end.
      const u1Result = await deliveredU1[0]!.run(ctx);
      if (!u1Result.ok) {
        return simWorldFailure(`delivered U1 regressed: ${u1Result.reason}`, u1Result.diff);
      }

      // C1 / U1: Closed list matches literal expected abilities and production validator.
      if (ASIDE_ABILITY_LIST.join(',') !== EXPECTED_ABILITIES.join(',')) {
        return simWorldFailure('ASIDE_ABILITY_LIST drifted from delivered set', JSON.stringify(ASIDE_ABILITY_LIST));
      }
      const validated = validateAsideTargets([
        { id: 'probe', host: 'probe.example', command: ['true'], capabilities: [...EXPECTED_ABILITIES] },
      ])[0]!.capabilities;
      if (validated.join(',') !== EXPECTED_ABILITIES.join(',')) {
        return simWorldFailure('validateAsideTargets drifted from delivered set', JSON.stringify(validated));
      }

      // E1: Adding C2/E1 or unknown/empty scene names to greenScenes leaves delivered rows pinned and idempotent.
      const withC2AndE1 = new Set([
        OUR_GREEN_BROWSER_SCENE,
        'EVERY-ASIDE-ABILITY-HAS-OURS-REST-C2',
        'EVERY-ASIDE-ABILITY-HAS-OURS-REST-C2-REST-E1',
        '',
        'UNKNOWN-SCENE',
      ]);
      const first = asideAbilityRows(withC2AndE1);
      const second = asideAbilityRows(withC2AndE1);
      if (JSON.stringify(first) !== JSON.stringify(second)) {
        return simWorldFailure('repeated asideAbilityRows calls are not idempotent', JSON.stringify({ first, second }));
      }
      const expectedPinned = [
        { ability: 'browser', oursScene: OUR_GREEN_BROWSER_SCENE, green: true, shownAsYes: true },
        { ability: 'repl', oursScene: null, green: false, shownAsYes: false },
        { ability: 'selection', oursScene: null, green: false, shownAsYes: false },
      ];
      if (JSON.stringify(first) !== JSON.stringify(expectedPinned)) {
        return simWorldFailure('delivered ability rows changed when C2/E1 scenes were present', JSON.stringify(first));
      }

      // U1: Empty/unknown greenScenes never flip any row to yes, and forged yes is refused.
      const emptyRows = asideAbilityRows(new Set());
      if (emptyRows.some((row) => row.green || row.shownAsYes)) {
        return simWorldFailure('empty greenScenes produced a yes row', JSON.stringify(emptyRows));
      }
      for (const forged of [
        [{ ability: 'repl' as const, oursScene: null, green: false, shownAsYes: true }],
        [{ ability: 'selection' as const, oursScene: 'EVERY-ASIDE-ABILITY-HAS-OURS-REST-C2', green: false, shownAsYes: true }],
      ]) {
        try {
          assertYesBackedByGreen(forged);
          return simWorldFailure('render gate accepted forged yes', JSON.stringify(forged));
        } catch {
          // refused as expected
        }
      }

      ctx.recorder.event('ability-ledger-e1', {
        seed: ctx.seed,
        rows: first.length,
        shownAsYes: first.filter((row) => row.shownAsYes).length,
      });
      ctx.recorder.event('simkit.metric', { rows: first.length, shownAsYes: 1, greenScenes: 1 });
      return { ok: true };
    },
  },
];
