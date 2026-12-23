// GOAL-ONE-50631-PROOF — fed-org registration verifies independent external list and kernel results
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const EXPECTED_OWN_IDS = [
  'FED-ORG-DETERMINISM',
  'FED-ORG-CALIBRATION',
  'FED-ORG-TARGET',
  'FED-ORG-HEADROOM',
  'FED-ORG-HELPERS',
  'FED-ORG-BODY',
] as const;

const EXPECTED_EXTERNAL_ENTRIES = [
  'KIT-KPI-WINDOW-EVENT-TIME@src/ux-sim/sim-world/fed-org/kit-kpi.ts',
  'KIT-KPI-RAW-JUDGMENT@src/ux-sim/sim-world/fed-org/kit-kpi.ts',
  'KIT-KPI-BREACH-DEBOUNCE@src/ux-sim/sim-world/fed-org/kit-kpi.ts',
  'CTX-BUS-DECIDE@src/ux-sim/sim-world/fed-org/context-bus.ts',
  'CTX-BUS-HQ-HANDOFF@src/ux-sim/sim-world/fed-org/context-bus.ts',
  'CTX-BUS-RAW-CONTEXT@src/ux-sim/sim-world/fed-org/context-bus.ts',
  'CTX-BUS-LOOP-STATUS@src/ux-sim/sim-world/fed-org/context-bus.ts',
  'CTX-BUS-FALLBACK@src/ux-sim/sim-world/fed-org/context-bus.ts',
  'RELAY-ORIGIN-ID-TAG@src/ux-sim/sim-world/fed-org/relay-origin-id.ts',
  'FED-DECISION-FENCE-AT-CUT@src/ux-sim/sim-world/fed-org/decision-fence-at-cut.ts',
  'FED-EVAL-SCORE@src/ux-sim/sim-world/fed-org/fed-eval.ts',
  'FED-EVAL-MISSING@src/ux-sim/sim-world/fed-org/fed-eval.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ONE-50631-PROOF',
    title: 'fed-org registration verifies independent external list and kernel results',
    async run(ctx) {
      const testPath = join(REPO_ROOT, 'src/ux-sim/sim-world/fed-org/scenarios.test.ts');
      const testSource = readFileSync(testPath, 'utf8');
      for (const entry of EXPECTED_EXTERNAL_ENTRIES) {
        if (!testSource.includes(entry)) {
          return simWorldFailure(
            `missing independent registration entry ${entry} in scenarios.test.ts`,
            `scenarios.test.ts must pin ${entry}`,
          );
        }
      }
      if (!testSource.includes('expect(extra.map((row) => `${row.id}@${row.module}`)).toEqual(expectedExtra)')) {
        return simWorldFailure(
          'scenarios.test.ts missing exact independent external list assertion',
          'scenarios.test.ts must assert exact equality against expectedExtra',
        );
      }
      if (!testSource.includes('runSimWorlds(')) {
        return simWorldFailure(
          'scenarios.test.ts missing kernel execution verification',
          'scenarios.test.ts must verify scenario IDs in runSimWorlds kernel results',
        );
      }

      const summary = await runSimWorlds({
        worldId: 'fed-org',
        stateRoot: ctx.universeRoot,
        runId: `goal-one-50631-proof-s${ctx.seed}`,
        seed: ctx.seed,
        engine: 'legacy',
        only: null,
        expectBaseFile: null,
        isolate: 'inline',
      });
      const byId = new Map(summary.scenarios.map((row) => [row.scenario, row]));
      const externalIds = EXPECTED_EXTERNAL_ENTRIES.map((entry) => entry.split('@')[0]!);
      for (const id of [...EXPECTED_OWN_IDS, ...externalIds]) {
        if (!byId.has(id)) {
          return simWorldFailure(
            `kernel run did not execute ${id}`,
            `expected ${id} in fed-org kernel summary`,
          );
        }
      }
      for (const id of [...EXPECTED_OWN_IDS, 'FED-EVAL-SCORE', 'FED-EVAL-MISSING']) {
        const verdict = byId.get(id)?.verdict;
        if (verdict !== 'pass') {
          return simWorldFailure(
            `kernel run ${id} verdict=${String(verdict)}`,
            `expected ${id} to pass in kernel summary`,
          );
        }
      }

      ctx.recorder.event('goal-one-50631-proof', {
        checkedExternalCount: EXPECTED_EXTERNAL_ENTRIES.length,
        executedCount: summary.scenarios.length,
        seed: ctx.seed,
      });
      return { ok: true };
    },
  },
];
