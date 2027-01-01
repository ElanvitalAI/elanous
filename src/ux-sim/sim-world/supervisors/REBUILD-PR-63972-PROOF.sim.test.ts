import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-63972-PROOF.js';

test('REBUILD-PR-63972-PROOF sim scene passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/REBUILD-PR-63972-PROOF.yaml'), 'utf8')).toContain('id: REBUILD-PR-63972-PROOF');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/REBUILD-PR-63972-PROOF.json'), 'utf8'));
  expect(expected.entries['supervisors/REBUILD-PR-63972-PROOF'].expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-63972-'));
  try {
    const scenario = simWorldScenarios.find((s) => s.id === 'REBUILD-PR-63972-PROOF')!;
    const result = await scenario.run({
      world: 'supervisors',
      scenarioId: 'REBUILD-PR-63972-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event() {}, metric() {} },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
