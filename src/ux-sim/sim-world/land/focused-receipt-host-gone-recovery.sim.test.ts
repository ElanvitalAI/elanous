import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './focused-receipt-host-gone-recovery.js';

test('FOCUSED-RECEIPT-HOST-GONE-RECOVERY: replacement receipt lands PR and clears host-unavailable without stale-head acceptance', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/land/focused-receipt-host-gone-recovery.yaml'), 'utf8');
  expect(pack).toContain('id: FOCUSED-RECEIPT-HOST-GONE-RECOVERY');
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['FOCUSED-RECEIPT-HOST-GONE-RECOVERY']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-focused-host-gone-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'land',
      scenarioId: 'FOCUSED-RECEIPT-HOST-GONE-RECOVERY',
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
}, 30_000);
