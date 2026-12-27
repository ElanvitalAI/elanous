import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GH-LIMIT-BACKS-OFF-BY-KIND.js';

test('recorded GitHub answers through the door in two seeded universes', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GH-LIMIT-BACKS-OFF-BY-KIND.yaml'), 'utf8')).toContain('id: GH-LIMIT-BACKS-OFF-BY-KIND');
  const expectations = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GH-LIMIT-BACKS-OFF-BY-KIND.json'), 'utf8'));
  expect(expectations.entries['supervisors/GH-LIMIT-BACKS-OFF-BY-KIND'].expect).toBe('green');
  const universeRoot = mkdtempSync('/tmp/gh-kind-sim-');
  try {
    for (const seed of [1, 2]) {
      const events: unknown[] = [];
      const ctx = { universeRoot, seed, recorder: { event: (...args: unknown[]) => events.push(args) } } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx), JSON.stringify(events)).toEqual({ ok: true });
    }
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
