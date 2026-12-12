import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DESIGN-BOARD-FLOW-WIREFRAME links steps and frames both ways and opens the clicked frame (5 seeds)', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-board-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DESIGN-BOARD-FLOW-WIREFRAME',
    seeds: [1, 2, 3, 4, 5],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-BOARD-FLOW-WIREFRAME']);
  expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
}, 120_000);
