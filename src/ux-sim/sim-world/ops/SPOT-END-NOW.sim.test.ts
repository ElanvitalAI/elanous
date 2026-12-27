import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './SPOT-END-NOW.js';

for (const seed of [1, 2]) {
  test(`ops/SPOT-END-NOW seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), `spot-end-now-${seed}-`));
    try {
      const scene = simWorldScenarios[0]!;
      const events: unknown[] = [];
      const result = await scene.run({ world: 'ops', scenarioId: scene.id, seed, engine: 'graph', universeRoot: root,
        random: () => 0.5, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext);
      expect(result).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
