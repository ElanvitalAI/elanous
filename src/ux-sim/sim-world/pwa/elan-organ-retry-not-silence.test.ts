import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3, 4, 5]) { // Source: weave-elan-union.sim.test.ts seeds.
  test(`organ retry scene seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'organ-retry-'));
    try {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'ELAN-ORGAN-RETRY-NOT-SILENCE', engine: 'legacy', seed, stateRoot, runId: `organ-retry-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      const row = result.scenarios[0]!;
      expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({ kind: 'pwa.elan-organ-retry-not-silence', data: { deferred: true, defects: 0, reason: true } }));
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
