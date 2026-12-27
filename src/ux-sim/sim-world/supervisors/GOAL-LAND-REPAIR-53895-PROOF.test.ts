import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';

test('registered repair proof runs both engines with real device and train paths', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-53895-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-53895-PROOF',
      engine: 'both', seed: 1, stateRoot: root, runId: 'proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('Elan pack runs the organ mail scene through the real device', async () => {
  const root = mkdtempSync(join(tmpdir(), 'elan-organ-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan', only: 'ELAN-ORGAN-MAIL-SIM-DEVICE',
      engine: 'both', seed: 1, stateRoot: root, runId: 'organ', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);

test('repair proof and both Elan device scenarios remain registered after merging main', () => {
  const supervisorsPack = loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT);
  expect(supervisorsPack.scenarios).toContainEqual({
    id: 'GOAL-LAND-REPAIR-53895-PROOF',
    module: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-53895-PROOF.ts',
  });
  const expectDoc = JSON.parse(readFileSync(join(SIM_WORLD_PACK_ROOT, 'expect/supervisors/GOAL-LAND-REPAIR-53895-PROOF.json'), 'utf8')) as {
    entries: Record<string, { expect: string }>;
  };
  expect(expectDoc.entries['supervisors/GOAL-LAND-REPAIR-53895-PROOF']?.expect).toBe('green');
  const elanPack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
  expect(elanPack.scenarios).toContainEqual({
    id: 'ELAN-RIGHTS-TURN-SIM-DEVICE',
    module: 'src/ux-sim/sim-world/elan/build-sim-device.ts',
  });
  expect(elanPack.scenarios).toContainEqual({
    id: 'ELAN-BUILD-SIM-DEVICE',
    module: 'src/ux-sim/sim-world/elan/build-sim-device.ts',
  });
});

test('proof-only repair note exempts the named asset-absorb cell', () => {
  const body = readFileSync(join(import.meta.dir, '../../../../artifacts/pr-body-note.txt'), 'utf8');
  expect(body).toContain('PR #53895');
  const facts: ProofFacts = {
    kinds: [['tests', /./]],
    extra: /^tests?.*/,
    body,
    names: ['ELAN-SIM-ASSET-ABSORB'],
    cells: [{ id: 'ELAN-SIM-ASSET-ABSORB', kind: 'code', owner: 'TC' }],
    exemptKinds: ['measure'],
    exemptIds: /^MAIN-RED-/,
  };
  expect(proofOnly([{ path: 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-53895-PROOF.ts', removed: '0' }], facts)).toBeNull();
});
