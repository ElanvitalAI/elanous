import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REVIEW-DIRECTION-MERGE-UNREAD.js';

test('supervisors/REVIEW-DIRECTION-MERGE-UNREAD passes and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/REVIEW-DIRECTION-MERGE-UNREAD.yaml'), 'utf8')).toContain('id: REVIEW-DIRECTION-MERGE-UNREAD');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/REVIEW-DIRECTION-MERGE-UNREAD.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['supervisors/REVIEW-DIRECTION-MERGE-UNREAD']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-direction-'));
  try {
    const ctx = {
      world: 'supervisors', scenarioId: 'REVIEW-DIRECTION-MERGE-UNREAD', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    expect(r).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
