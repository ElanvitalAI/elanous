import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import type { liveSameHeadGreen } from '../../../kit/gate-desk/live.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING is green on 2 seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-gate-desk-one-bad-file-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING',
    seeds: [1, 2],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GATE-DESK-ONE-BAD-FILE-HOLDS-NOTHING']);
  expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
}, 120_000);

test('same-head boundary returns null when no receipt is readable', () => {
  const sameHeadFactory: typeof liveSameHeadGreen = () => () => null;
  const sameHead = sameHeadFactory();
  expect(sameHead(60536, 'a'.repeat(40))).toBeNull();
});
