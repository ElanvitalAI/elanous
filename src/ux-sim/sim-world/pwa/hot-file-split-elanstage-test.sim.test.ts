import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2, 3]) { // Source: CONTRACT proof_budget.seeds = 3.
  test(`ElanStage test split scene seed ${seed}`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'elanstage-split-'));
    try {
      const result = await runSimWorlds({ worldId: 'pwa', only: 'HOT-FILE-SPLIT-ELANSTAGE-TEST-85E7A0', engine: 'legacy', seed, stateRoot, runId: `elanstage-split-${seed}`, isolate: 'inline', expectBaseFile: null });
      expect(result.scenarios).toHaveLength(1);
      const row = result.scenarios[0]!;
      expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'pwa.hot-file-split-elanstage-test',
        data: expect.objectContaining({ hotBefore: 271, testFiles: 4, harnessImporters: 4, cycles: 0, sameTests: true }),
      }));
    } finally { rmSync(stateRoot, { recursive: true, force: true }); }
  });
}
