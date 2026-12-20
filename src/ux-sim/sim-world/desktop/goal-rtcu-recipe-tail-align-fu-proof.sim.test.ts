import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit desktop/GOAL-RTCU-RECIPE-TAIL-ALIGN-FU-PROOF keeps explicit tails and refuses ambiguous plans on the legacy engine', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-rtcu-tail-align-fu-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'desktop/GOAL-RTCU-RECIPE-TAIL-ALIGN-FU-PROOF',
    seeds: [1, 2], engine: 'legacy',
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-RTCU-RECIPE-TAIL-ALIGN-FU-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 300_000);
