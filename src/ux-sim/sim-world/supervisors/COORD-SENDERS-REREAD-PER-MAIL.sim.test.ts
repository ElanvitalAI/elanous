import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COORD-SENDERS-REREAD-PER-MAIL.js';

test('COORD-SENDERS-REREAD-PER-MAIL scene and shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/COORD-SENDERS-REREAD-PER-MAIL.yaml'), 'utf8')).toContain('id: COORD-SENDERS-REREAD-PER-MAIL');
  const expected = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/COORD-SENDERS-REREAD-PER-MAIL.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(expected.entries['supervisors/COORD-SENDERS-REREAD-PER-MAIL']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-coord-senders-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: 'COORD-SENDERS-REREAD-PER-MAIL', seed: 1, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
