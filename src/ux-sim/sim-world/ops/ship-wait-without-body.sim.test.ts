import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

for (const ref of [
  'ops/SHIP-WAIT-WITHOUT-BODY-PROOF',
  'ops/SHIP-WAIT-WITHOUT-BODY-PROOF-NEVER-CONFIRMED',
  'ops/SHIP-WAIT-WITHOUT-BODY-PROOF-SENDER-RESTART',
]) {
  test(`SimKit ${ref} passes twice in the same folder`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'sim-ship-wait-'));
    tempDirs.push(parent);
    for (let run = 0; run < 2; run++) {
      const result = await runSimKit({
        ref,
        seeds: [1],
        isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true },
        parent,
        publish: () => null,
        sourceHead: null,
      });
      expect(result.receipt.why).toEqual([]);
      expect(result.receipt.verdict).toBe('green');
    }
  }, 60_000);
}
