import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './WINGRID-OFFICE-SEES-FREE-MEMORY.js';

test('WINGRID office sees free, inactive and speculative Mac memory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wingrid-memory-'));
  try {
    for (const seed of [1, 2, 3]) {
      expect(await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed, universeRoot: join(root, String(seed)), random: () => 0 } as any)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
