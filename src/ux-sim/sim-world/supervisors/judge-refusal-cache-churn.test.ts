import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

for (const scene of ['JUDGE-REFUSAL-CACHE-CHURN', 'MAIN-RED-WAVE-658']) {
  test(`SimKit supervisors/${scene} preserves refusals and retries build-scoped failures`, async () => {
    const parent = mkdtempSync(join(tmpdir(), 'sim-refusal-cache-churn-'));
    tempDirs.push(parent);
    for (let replay = 0; replay < 2; replay++) {
      const result = await runSimKit({
        ref: `supervisors/${scene}`,
        onlyScenes: [scene],
        seeds: [1],
        engine: 'both',
        isolate: 'inline',
        isolationDeps: { lockParent: parent, portFree: async () => true },
        parent,
        publish: () => null,
        sourceHead: null,
      });
      expect(result.receipt.why).toEqual([]);
      expect(result.receipt.verdict).toBe('green');
      expect(result.receipt.scenes).toEqual([scene]);
      expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
    }
  }, 300_000);
}
