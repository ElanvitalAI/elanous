import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './PROMISE-KEPT-COUNCIL-ROOM-VIEW.js';

test('old checks and PWA view contract hold for seeds 1..3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'council-promise-'));
  try {
    for (const seed of [1, 2, 3]) {
      const result = await simWorldScenarios[0]!.run({ seed, universeRoot: join(root, String(seed)), recorder: { event() {} } } as never);
      expect(result).toEqual({ ok: true });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
