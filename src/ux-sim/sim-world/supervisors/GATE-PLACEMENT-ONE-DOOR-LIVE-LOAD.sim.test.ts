import { tmpdir } from 'node:os';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as placement } from './GATE-PLACEMENT-ONE-DOOR-LIVE-LOAD.js';
import { simWorldScenarios as landing } from './GOAL-LAND-REPAIR-49204-PROOF.js';

for (const [name, simWorldScenarios] of [
  ['all four real placement doors preserve review fallback order', placement],
  ['all four placement doors and only a matching receipt lands', landing],
] as const) test(name, async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-scene-test-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      world: 'supervisors', universeRoot: root, scenarioId: simWorldScenarios[0]!.id, seed: 1, engine: 'legacy',
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      recorder: { event() {} } as never,
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
