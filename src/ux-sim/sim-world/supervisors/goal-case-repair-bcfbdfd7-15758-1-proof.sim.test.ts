import { expect, test } from 'bun:test';
import { beforeAll } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';

let scenarios: typeof import('./goal-case-repair-bcfbdfd7-15758-1-proof.js').simWorldScenarios;
beforeAll(async () => { scenarios = (await import('./goal-case-repair-bcfbdfd7-15758-1-proof.js')).simWorldScenarios; });

test('registered proof and green expectation run the real push hook scene', async () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/supervisors/goal-case-repair-bcfbdfd7-15758-1-proof.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-case-repair-bcfbdfd7-15758-1-proof.json', 'utf8'));
  expect(pack).toContain('id: GOAL-CASE-REPAIR-BCFBDFD7-15758-1-PROOF');
  expect(pack).toContain('module: src/ux-sim/sim-world/supervisors/goal-case-repair-bcfbdfd7-15758-1-proof.ts');
  expect(expected.entries['supervisors/GOAL-CASE-REPAIR-BCFBDFD7-15758-1-PROOF'].expect).toBe('green');
  const simWorldScenarios = scenarios;
  const root = mkdtempSync(join(tmpdir(), 'review-scene-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
