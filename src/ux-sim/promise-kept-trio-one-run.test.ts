import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { resolveSimKitPackRef } from './simkit/pack-ref.js';

test('the promised and original trio scene IDs both select and pass their checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trio-scenes-'));
  try {
    for (const id of ['PROMISE-KEPT-TRIO-ONE-RUN', 'TRIO-ONE-RUN']) {
      expect(resolveSimKitPackRef(`desktop/${id}`).scenes).toEqual([id]);
      const result = await runSimWorlds({ worldId: 'desktop', only: id, seed: 1, engine: 'legacy',
        stateRoot: root, runId: id, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios.map(row => [row.scenario, row.actual, row.verdict])).toEqual([[id, 'pass', 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000); // source: 내부 문서 `SIMKIT`
