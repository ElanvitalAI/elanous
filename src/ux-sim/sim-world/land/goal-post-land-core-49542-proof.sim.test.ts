import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-post-land-core-49542-proof.js';

test('GOAL-POST-LAND-CORE-49542-PROOF runs the real Guardian reconcile path', async () => {
  const universeRoot = mkdtempSync('/tmp/goal-post-land-core-49542-test-');
  try {
    const scene = simWorldScenarios.find(scenario => scenario.id === 'GOAL-POST-LAND-CORE-49542-PROOF')!;
    const result = await scene.run({
      universeRoot,
      scenarioId: scene.id,
      seed: 1,
      recorder: { event: () => {}, step: () => {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('GOAL-POST-LAND-CORE-49542-PROOF has its pack and green expectation row', () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/goal-post-land-core-49542-proof.yaml'), 'utf8');
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/goal-post-land-core-49542-proof.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(pack).toContain('id: GOAL-POST-LAND-CORE-49542-PROOF');
  expect(pack).toContain('module: src/ux-sim/sim-world/land/goal-post-land-core-49542-proof.ts');
  expect(expectations.entries?.['land/GOAL-POST-LAND-CORE-49542-PROOF']?.expect).toBe('green');
});
