import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit elan-organ/DESIGN-ORGAN-V0-2-TICK walks a design unit through formation, decomposition, dissolution', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-organ-tick-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'elan-organ/DESIGN-ORGAN-V0-2-TICK',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-ORGAN-V0-2-TICK']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
});
