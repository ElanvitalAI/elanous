import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('document repair proof runs through the actual document tab', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-64446-'));
  dirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/GOAL-LAND-REPAIR-64446-PROOF', seeds: [1, 2, 3], isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-64446-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000);
