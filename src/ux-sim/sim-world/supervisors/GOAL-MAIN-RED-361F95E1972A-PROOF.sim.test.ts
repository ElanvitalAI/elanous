import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-361F95E1972A-PROOF.js';

test('real load-order ratchet goes red when its repair is removed', async () => {
  const id = 'GOAL-MAIN-RED-361F95E1972A-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors', `${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const table = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors', `${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-proof-test-'));
  const events: unknown[] = [];
  try {
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      recorder: { event: (_kind: string, data: unknown) => events.push(data) }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ current: '6 pass / 0 fail', removedRepair: '1 pass / 5 fail' }]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 240_000);
