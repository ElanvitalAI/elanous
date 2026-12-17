import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from '../world-registry.js';

// SIM-DUP-ID-HQ-MISSION-LINT-FU: `sim world run all` refuses a scenario id that sits in two packs (kernel precheck 5),
// so the contract's proof scene must be registered in exactly the pack its ref names.
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

describe('HQ-MISSION-LINT-MARKER pack ownership', () => {
  test('every proof ref of the goal contract resolves to exactly one pack, the one the ref names', () => {
    const contract = parseYaml(readFileSync(join(REPO_ROOT, 'docs/goals/HQ-MISSION-LINT-MARKER.contract.yaml'), 'utf8')) as
      Record<string, unknown>;
    const refs = new Set<string>();
    for (const key of ['core', 'edges', 'universe'] as const)
      for (const row of (contract[key] as { proof?: { ref?: string } }[] | undefined) ?? [])
        if (row.proof?.ref) refs.add(row.proof.ref);
    expect([...refs]).toEqual(['desktop/HQ-MISSION-LINT-MARKER']);
    for (const ref of refs) {
      const [world, id] = ref.split('/') as [string, string];
      const owners = discoverSimWorldIds().filter((candidate) =>
        loadSimWorldPack(candidate, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.some((row) => row.id === id));
      expect(owners).toEqual([world]);
    }
  });
});
