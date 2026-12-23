import { tmpdir } from 'node:os';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-49204-PROOF.js';

test('synthetic guardian load reaches all four real placement doors and only a matching receipt lands', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-scene-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      world: 'supervisors', universeRoot: root, scenarioId: simWorldScenarios[0]!.id, seed: 1, engine: 'legacy',
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      recorder: { event() {} } as never,
    });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
