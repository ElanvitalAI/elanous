import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios } from './core-findings-worker-4.js';

test('CORE-FINDINGS-WORKER-4 preserves both pregate scenario paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'core-findings-worker-4-'));
  try {
    const ctx = {
      world: 'fleet', scenarioId: 'CORE-FINDINGS-WORKER-4', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, readProduct: () => {},
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('CORE-FINDINGS-WORKER-4 supplies the proof-only tests-only body when product code is already on main', () => {
  const files = [{ path: 'src/ux-sim/sim-world/fleet/core-findings-worker-4-rest-e1.ts', removed: '0' }];
  const facts = {
    kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.ts$|^src\/ux-sim\/|^scripts\/ratchets\//]] as [string, RegExp][],
    extra: new RegExp('^tests?/'),
    body: '칸: CORE-FINDINGS-WORKER-4',
    names: ['CORE-FINDINGS-WORKER-4'],
    cells: [{ id: 'CORE-FINDINGS-WORKER-4', kind: 'code', owner: 'OP' }],
    exemptKinds: ['measure'],
    exemptIds: /^MAIN-RED-/,
  };
  expect(proofOnly(files, facts)?.reason).toBe('proof only: CORE-FINDINGS-WORKER-4 asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.');
  expect(proofOnly(files, { ...facts, body: [facts.body, 'Changes: tests only — origin/main already contains the salvage pregate product repair; this commit proves the shipped scene.'].join('\n') })).toBeNull();
});
