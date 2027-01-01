import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './WINGRID-ADD-OR-CHANGE-ONE-PC.js';

test('WINGRID add, remove, or replace one PC while others work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'wingrid-member-'));
  try {
    for (const seed of [1, 2, 3]) {
      expect(await simWorldScenarios[0]!.run({ world: 'desktop', scenarioId: simWorldScenarios[0]!.id, engine: 'legacy', seed, universeRoot: join(root, String(seed)), random: () => 0 } as any)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
