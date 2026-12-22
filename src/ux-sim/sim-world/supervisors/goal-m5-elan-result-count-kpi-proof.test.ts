import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit supervisors/GOAL-M5-ELAN-RESULT-COUNT-KPI-PROOF counts distinct verified repaired PRs on both engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-m5-result-count-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/GOAL-M5-ELAN-RESULT-COUNT-KPI-PROOF',
    seeds: [1], engine: "both",
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-M5-ELAN-RESULT-COUNT-KPI-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 300_000);
