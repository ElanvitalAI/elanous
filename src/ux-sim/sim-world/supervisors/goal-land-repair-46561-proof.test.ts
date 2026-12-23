import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test.each(['GOAL-LAND-REPAIR-46561-PROOF', 'GOAL-REPAIR-48546-PROOF', 'GOAL-LAND-REPAIR-48546-PROOF'])('%s accepts duplicate GREEN after settlement without restarting', async id => {
  const parent = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'sim-land-repair-46561-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: `supervisors/${id}`,
    seeds: [1], engine: 'legacy',
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual([id]);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 300_000);
