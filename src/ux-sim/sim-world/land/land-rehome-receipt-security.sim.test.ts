import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './land-rehome-receipt-security.js';

test('rehomed same-head receipt retains security block and security-4 car boards train after terra WARN', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/land-rehome-receipt-security.yaml'), 'utf8');
  expect(pack).toContain('id: LAND-REHOME-RECEIPT-SECURITY');
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['LAND-REHOME-RECEIPT-SECURITY']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-rehome-sec-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'land',
      scenarioId: 'LAND-REHOME-RECEIPT-SECURITY',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });
    const doneWhen = events.filter((event) => event.kind === 'done-when');
    expect(doneWhen).toHaveLength(3);
    expect(doneWhen.every((event) => (event.data as { pass: boolean }).pass)).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
