import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/LAND-REFUSAL-GUARD-CRASH-AS-INFRA-PROOF is green on one seed', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-guard-crash-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/LAND-REFUSAL-GUARD-CRASH-AS-INFRA-PROOF',
    seeds: [1],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['LAND-REFUSAL-GUARD-CRASH-AS-INFRA-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 120_000);
