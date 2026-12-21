import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) {
  test(`six form roles and vault boundaries, seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'form-roles-'));
    try {
      const result = await runSimWorlds({
        worldId: 'browser', only: 'BROWSER-FORM-AUTOCOMPLETE-UNDERSTAND', engine: 'graph', seed,
        runId: 'form-roles', stateRoot, expectBaseFile: null, isolate: 'inline',
      });
      expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
      const dir = result.scenarios[0]!.dir;
      for (const file of ['events.jsonl', 'walk.json', 'seam-calls.jsonl']) {
        expect(readFileSync(join(dir, file), 'utf8')).not.toContain(`private-${seed}-field-canary`);
      }
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  });
}
