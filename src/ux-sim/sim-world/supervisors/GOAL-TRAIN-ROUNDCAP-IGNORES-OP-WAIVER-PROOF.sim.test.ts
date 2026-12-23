import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit supervisors/GOAL-TRAIN-ROUNDCAP-IGNORES-OP-WAIVER-PROOF is green on one seed', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-round-cap-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'supervisors/GOAL-TRAIN-ROUNDCAP-IGNORES-OP-WAIVER-PROOF',
    seeds: [1],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-TRAIN-ROUNDCAP-IGNORES-OP-WAIVER-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 120_000);
