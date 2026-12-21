import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/PREGATE-INFRA-ERROR-NOT-RED is green on 3 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-pregate-infra-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/PREGATE-INFRA-ERROR-NOT-RED',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['PREGATE-INFRA-ERROR-NOT-RED']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 120_000);
