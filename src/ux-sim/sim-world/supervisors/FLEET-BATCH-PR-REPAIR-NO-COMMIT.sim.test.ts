import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { repairScene, simWorldScenarios } from './FLEET-BATCH-PR-REPAIR-NO-COMMIT.js';

test('supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.yaml'), 'utf8')).toContain('id: FLEET-BATCH-PR-REPAIR-NO-COMMIT');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/FLEET-BATCH-PR-REPAIR-NO-COMMIT']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fleet-pr-repair-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'FLEET-BATCH-PR-REPAIR-NO-COMMIT', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    if (!r.ok) {
      const dir = mkdtempSync(join(tmpdir(), 'sim-fleet-pr-repair-dbg-'));
      try { console.error(JSON.stringify((await repairScene(dir)).observed, null, 1).slice(0, 6000)); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
