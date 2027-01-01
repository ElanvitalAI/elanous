import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './REBUILD-PR-62896-PROOF.js';

test('reclaimable Mac memory admits clones and pins refusal boundaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rebuild-62896-'));
  try {
    for (const seed of [1, 2, 3]) {
      expect(await simWorldScenarios[0]!.run({ world: 'supervisors', scenarioId: 'REBUILD-PR-62896-PROOF', engine: 'legacy', seed, universeRoot: join(root, String(seed)), random: () => 0, recorder: { event() {} } } as any)).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
