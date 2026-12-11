// REVIEW-WAIVER-PRIORITY-SLOT-WASTE — the cell's proof command: runs judge/REVIEW-WAIVER-PRIORITY-SLOT-WASTE (replay of 12-10
// 22:03Z held 6 ⊕ 22:27Z measured 6 · judged 0) ⊕ the two neighbouring priority scenes it must keep green.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

for (const only of ['REVIEW-WAIVER-PRIORITY-SLOT-WASTE', 'REVIEW-WAIVER-PRIORITY-FAIRNESS', 'REVIEW-WAIVER-COLLECT-THROUGHPUT']) {
  test(`${only}: green`, async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-priority-slots-'));
    try {
      const summary = await runSimWorlds({
        worldId: 'judge', seed: 1, engine: 'both', only, expectBaseFile: null, runId: `rw-slots-${only.toLowerCase()}`, stateRoot, isolate: 'inline',
      });
      const failed = summary.scenarios.filter((row) => row.verdict !== 'pass');
      expect(failed.map((row) => `${row.verdict}: ${readFileSync(join(row.dir, 'events.jsonl'), 'utf8').slice(-600)}`)).toEqual([]);
      expect(summary.scenarios.length).toBeGreaterThan(0);
    } finally {
      rmSync(stateRoot, { recursive: true, force: true });
    }
  }, 180_000);
}
