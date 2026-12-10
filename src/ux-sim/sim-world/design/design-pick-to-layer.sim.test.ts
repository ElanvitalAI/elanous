import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DESIGN-PICK-TO-LAYER converts a Browser-tab selection into a Design layer DOM offline', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-pick-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DESIGN-PICK-TO-LAYER',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-PICK-TO-LAYER']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
});
