import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit ops/FU-RECOVERY-B57D5757392989BC79BB-344 is green on 3 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-344-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'ops/FU-RECOVERY-B57D5757392989BC79BB-344',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['FU-RECOVERY-B57D5757392989BC79BB-344']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 120_000);
