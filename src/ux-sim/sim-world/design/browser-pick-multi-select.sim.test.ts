import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/BROWSER-PICK-MULTI-SELECT Shift-click picks → one group of 3 · skips explained · network 0 (3 seeds)', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-browser-pick-multi-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/BROWSER-PICK-MULTI-SELECT',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['BROWSER-PICK-MULTI-SELECT']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000);
