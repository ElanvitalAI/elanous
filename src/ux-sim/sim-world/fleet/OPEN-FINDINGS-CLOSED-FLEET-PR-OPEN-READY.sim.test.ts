import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { runSimWorlds } from '../kernel.js';

test('fleet delivery pregate is observed at the PR boundary across two seeds', async () => {
  for (const seed of [1, 2]) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'fleet-pr-delivery-'));
    try {
      const result = await runSimWorlds({ worldId: 'fleet', seed, engine: 'both', only: 'OPEN-FINDINGS-CLOSED-FLEET-PR-OPEN-READY', stateRoot, runId: `delivery-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  }
}, 120_000);

const FLEET_CELL = 'FLEET-PR-OPEN-READY';
const FLEET_PROOF_REFUSAL = `proof only: ${FLEET_CELL} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`;
const FLEET_TESTS_ONLY_BODY = `Cell: ${FLEET_CELL}\nChanges: tests only — this scene verifies the existing child-harness PR delivery boundary without changing product behavior.`;
const FLEET_PROOF_FILES = [
  { path: 'src/ux-sim/sim-world/fleet/OPEN-FINDINGS-CLOSED-FLEET-PR-OPEN-READY.sim.test.ts', removed: '0' },
  { path: 'src/ux-sim/sim-world/fleet/OPEN-FINDINGS-CLOSED-FLEET-PR-OPEN-READY.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/fleet/open-findings-closed-fleet-pr-open-ready.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/fleet/open-findings-closed-fleet-pr-open-ready.yaml', removed: '0' },
] as const;
const FLEET_PROOF_POLICY = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));

test('fleet scene clears its proof-only refusal with an explicit tests-only body', () => {
  const facts = {
    ...FLEET_PROOF_POLICY.proofOnly!,
    kinds: FLEET_PROOF_POLICY.systemLands!.kinds,
    names: [FLEET_CELL],
    cells: [{ id: FLEET_CELL, kind: 'code', owner: 'TC' }],
  };
  const refused = proofOnly(FLEET_PROOF_FILES, { ...facts, body: `Cell: ${FLEET_CELL}` });
  expect(refused?.reason).toBe(FLEET_PROOF_REFUSAL);
  const accepted = proofOnly(FLEET_PROOF_FILES, { ...facts, body: FLEET_TESTS_ONLY_BODY });
  expect(accepted).toBeNull();
});
