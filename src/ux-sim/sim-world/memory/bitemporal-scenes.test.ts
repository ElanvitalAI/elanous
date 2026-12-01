import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const engine of ['legacy', 'graph'] as const) {
  for (const seed of [1, 2, 3, 4, 5]) {
    for (const only of ['ME1-EXPIRY-JUST-AFTER', 'ME1-SUPERSEDED']) {
      test(`E4 ${engine} seed=${seed} ${only}`, async () => {
        const stateRoot = mkdtempSync(join(tmpdir(), 'memory-e4-'));
        const result = await runSimWorlds({ worldId: 'memory', seed, engine, only,
          expectBaseFile: null, stateRoot, runId: `e4-${engine}-${seed}-${only}`, isolate: 'inline' });
        console.log(JSON.stringify({ engine, seed, only, scenarios: result.scenarios }));
        expect(result.scenarios).toHaveLength(1);
        expect(result.scenarios[0]).toMatchObject({ scenario: only, actual: 'pass', verdict: 'pass' });
      }, 120_000);
    }
  }
}
