import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasDesktopCollision, simWorldScenarios } from './GOAL-LAND-REPAIR-47551-PROOF.js';

test('detects a duplicate desktop scene in a differently named pack', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-47551-'));
  try {
    for (const world of ['desktop', 'other']) mkdirSync(join(root, 'packs', world), { recursive: true });
    const row = '  - { id: WIN-POLICY-PATH-BAKED, module: src/ux-sim/sim-world/desktop/win-policy-path-baked.ts }\n';
    writeFileSync(join(root, 'packs/desktop/original.yaml'), `schema: 1\nworld: desktop\nscenarios:\n${row}`);
    expect(hasDesktopCollision(root)).toBe(false);
    writeFileSync(join(root, 'packs/other/renamed.yaml'), `schema: 1\nworld: other\nscenarios:\n${row}`);
    expect(hasDesktopCollision(root)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('LAND-REPAIR-47551 runs the registered desktop relocation and recovery scene', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const result = await simWorldScenarios[0]!.run({
    universeRoot: '',
    recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
  } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toContainEqual({ name: 'desktop.win-policy-path', data: {
    bundle: ['deleted', 'planted', 'garbage'], plainNodeReadsFile: true, bakedFolder: true, failedChecks: 2, detects: 3,
  } });
  expect(events).toContainEqual({ name: 'land-repair-47551-proof', data: { ok: true, owner: 'desktop/WIN-POLICY-PATH-BAKED' } });
});
