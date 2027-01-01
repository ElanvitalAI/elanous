import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { repairProofRefusal } from './PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING.js';

test('scene checks refusal and requires a nonempty tests-only explanation', () => {
  expect(repairProofRefusal('')?.reason).toBe('proof only: LAND-REPAIR-54903-REST-REMAINING asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(repairProofRefusal('Changes: tests only — ')).not.toBeNull();
  expect(repairProofRefusal('Changes: tests only — PR #56262 changed green-chunk on main; this PR adds proof coverage.')).toBeNull();
});

test('proof-only gate requires a reason for the actual repair scene files', () => {
  const files = [
    'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING.sim.test.ts',
    'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING.ts',
    'src/ux-sim/worlds/expect/supervisors/promise-kept-land-repair-54903-rest-remaining.json',
    'src/ux-sim/worlds/packs/supervisors/promise-kept-land-repair-54903-rest-remaining.yaml',
  ].map(path => ({ path, removed: '0' }));
  const facts: ProofFacts = {
    kinds: [['tests', /^src\/ux-sim\//]], extra: /^tests?\//,
    exemptKinds: ['measure'], exemptIds: /^MAIN-RED-/,
    body: '', names: ['LAND-REPAIR-54903-REST-REMAINING'],
    cells: [{ id: 'LAND-REPAIR-54903-REST-REMAINING', kind: 'code', owner: 'OP' }],
  };
  expect(proofOnly(files, facts)?.reason).toBe('proof only: LAND-REPAIR-54903-REST-REMAINING asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — the product repair was already landed in PR #56262.' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — ' })).not.toBeNull();
});

describe('PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING', () => {
  test('registers through the shipped world pack loader', () => {
    const pack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
    expect(pack.scenarios.some(s => s.id === 'PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING')).toBe(true);
  });

  for (const seed of [1, 2, 3]) {
    test(`runs through the shipped world entry on seed ${seed}`, async () => {
      const root = mkdtempSync(join(tmpdir(), `promise-kept-54903-${seed}-`));
      try {
        const result = await runSimWorlds({
          worldId: 'supervisors',
          seed,
          engine: 'both',
          only: 'PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING',
          stateRoot: root,
          runId: `promise-kept-54903-${seed}`,
          expectBaseFile: null,
          isolate: 'inline',
        });
        expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
        expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
          ['legacy', 'green', 'pass', 'pass'],
          ['graph', 'green', 'pass', 'pass'],
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 240_000);
  }
});
