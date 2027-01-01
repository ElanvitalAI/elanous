import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './WINGRID-THREE-CLONES-IN-THE-MEMORY.js';

test('five simultaneous office requests share three memory places', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wingrid-three-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed, universeRoot: join(root, String(seed)), random: () => 0 } as any);
      expect(result, `seed ${seed}: ${JSON.stringify(result)}`).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
