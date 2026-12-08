// RAIL-HOSTS-SCENARIO-INVENTORY — The evidence inventory covers every parent acceptance scenario.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseYaml } from 'yaml';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';
import {
  listHostFactsAcceptanceScenarios,
  simWorldScenarios as hostFactsScenarios,
} from './host-facts-scenarios.js';

const EXPECTED_IDS = [
  'HOSTFACTS-ROUTED',
  'HOSTFACTS-MAINT-RESERVED',
  'HOSTFACTS-LEDGER-FAULT',
  'HOSTFACTS-ON-CHANGE',
] as const;

const EXPECTED_CATEGORIES = ['normal', 'edge', 'fault', 'normal'] as const;
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const MODULE_PATH = 'src/ux-sim/sim-world/machine-infra/host-facts-scenarios.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RAIL-HOSTS-SCENARIO-INVENTORY',
    title: 'The evidence inventory covers every parent acceptance scenario',
    async run(ctx) {
      const inventory = listHostFactsAcceptanceScenarios();
      const exportedIds = hostFactsScenarios.map((scenario) => scenario.id);
      const pack = parseYaml(
        readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/sim-world-machine-infra.yaml'), 'utf8'),
      ) as { scenarios?: Array<{ id: string; module: string }> };
      const packIds = (pack.scenarios ?? [])
        .filter((entry) => entry.module === MODULE_PATH)
        .map((entry) => entry.id);
      const expectDoc = JSON.parse(
        readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/machine-infra.json'), 'utf8'),
      ) as { entries?: Record<string, { expect: string }> };

      const actual = {
        inventoryIds: inventory.map((entry) => entry.id),
        exportedIds,
        packIds,
        categories: inventory.map((entry) => entry.category),
        expectStatuses: inventory.map((entry) => expectDoc.entries?.[entry.simRef]?.expect ?? null),
      };
      const expected = {
        inventoryIds: [...EXPECTED_IDS],
        exportedIds: [...EXPECTED_IDS],
        packIds: [...EXPECTED_IDS],
        categories: [...EXPECTED_CATEGORIES],
        expectStatuses: ['green', 'green', 'green', 'green'],
      };

      ctx.recorder.event('machine-infra.host-facts-inventory', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        tasks: inventory.length,
        completed: inventory.length,
        hints: 0,
        calls: 4,
        timeMs: 40,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true }
        : {
            ok: false,
            reason: 'host-facts-inventory-mismatch',
            diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
          };
    },
  },
];
