// RAIL-HOSTS-FROM-WORLD-FACTS-4-1 — focused inventory test enumerating every parent acceptance
// scenario represented by `host-facts-scenarios.ts`.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  listHostFactsAcceptanceScenarios,
  simWorldScenarios,
} from './host-facts-scenarios.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PACK_PATH = join(REPO_ROOT, 'src/ux-sim/worlds/sim-world-machine-infra.yaml');
const EXPECT_PATH = join(REPO_ROOT, 'src/ux-sim/worlds/expect/machine-infra.json');
const MODULE_REL_PATH = 'src/ux-sim/sim-world/machine-infra/host-facts-scenarios.ts';

const EXPECTED_SCENARIO_IDS = [
  'HOSTFACTS-ROUTED',
  'HOSTFACTS-MAINT-RESERVED',
  'HOSTFACTS-LEDGER-FAULT',
  'HOSTFACTS-ON-CHANGE',
] as const;

test('enumerates every parent acceptance scenario represented by host-facts-scenarios.ts', () => {
  const inventory = listHostFactsAcceptanceScenarios();
  expect(inventory.map((entry) => entry.id)).toEqual([...EXPECTED_SCENARIO_IDS]);
  expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual([...EXPECTED_SCENARIO_IDS]);
  expect(inventory).toEqual([
    {
      id: 'HOSTFACTS-ROUTED',
      title: 'host facts written each pulse route pregate through resource-facts (an unreachable host is gone, the HQ host never)',
      category: 'normal',
      world: 'machine-infra',
      module: MODULE_REL_PATH,
      simRef: 'machine-infra/HOSTFACTS-ROUTED',
      simCommand: 'eln sim run machine-infra/HOSTFACTS-ROUTED',
    },
    {
      id: 'HOSTFACTS-MAINT-RESERVED',
      title: 'a host in a maintenance window is written reserved (out of routing) although its probe is healthy; back in pool → healthy',
      category: 'edge',
      world: 'machine-infra',
      module: MODULE_REL_PATH,
      simRef: 'machine-infra/HOSTFACTS-MAINT-RESERVED',
      simCommand: 'eln sim run machine-infra/HOSTFACTS-MAINT-RESERVED',
    },
    {
      id: 'HOSTFACTS-LEDGER-FAULT',
      title: 'a missing / corrupt ledger → resource-facts defaults; a failed facts write is observed, never thrown',
      category: 'fault',
      world: 'machine-infra',
      module: MODULE_REL_PATH,
      simRef: 'machine-infra/HOSTFACTS-LEDGER-FAULT',
      simCommand: 'eln sim run machine-infra/HOSTFACTS-LEDGER-FAULT',
    },
    {
      id: 'HOSTFACTS-ON-CHANGE',
      title: 'the 임대관 rewrites a host row only on a material change (quiet pulse = 0 rows)',
      category: 'normal',
      world: 'machine-infra',
      module: MODULE_REL_PATH,
      simRef: 'machine-infra/HOSTFACTS-ON-CHANGE',
      simCommand: 'eln sim run machine-infra/HOSTFACTS-ON-CHANGE',
    },
  ]);

  const pack = parseYaml(readFileSync(PACK_PATH, 'utf8')) as {
    scenarios?: Array<{ id: string; module: string }>;
  };
  const packIds = (pack.scenarios ?? [])
    .filter((entry) => entry.module === MODULE_REL_PATH)
    .map((entry) => entry.id);
  expect(packIds).toEqual([...EXPECTED_SCENARIO_IDS]);

  const expectDoc = JSON.parse(readFileSync(EXPECT_PATH, 'utf8')) as {
    entries?: Record<string, { expect: string }>;
  };
  for (const entry of inventory) {
    expect(expectDoc.entries?.[entry.simRef]?.expect).toBe('green');
  }
});

test('every enumerated scenario exposes an executable SimWorldScenario entry and distinct simRef', () => {
  const inventory = listHostFactsAcceptanceScenarios();
  const byId = new Map(simWorldScenarios.map((scenario) => [scenario.id, scenario]));
  const seenRefs = new Set<string>();
  for (const entry of inventory) {
    const scenario = byId.get(entry.id);
    expect(scenario).toBeDefined();
    expect(typeof scenario?.run).toBe('function');
    expect(seenRefs.has(entry.simRef)).toBe(false);
    seenRefs.add(entry.simRef);
  }
  expect(seenRefs.size).toBe(4);
});
