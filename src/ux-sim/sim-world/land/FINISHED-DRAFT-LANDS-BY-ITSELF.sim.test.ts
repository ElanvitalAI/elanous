import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/FINISHED-DRAFT-LANDS-BY-ITSELF is green on 2 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-finished-draft-lands-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/FINISHED-DRAFT-LANDS-BY-ITSELF',
    seeds: [1, 2],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['FINISHED-DRAFT-LANDS-BY-ITSELF']);
  expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 120_000);
