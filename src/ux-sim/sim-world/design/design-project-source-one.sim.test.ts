import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DESIGN-PROJECT-SOURCE-ONE-1213 one Design project for home · board calls · Send to Canvas · Save Component (3 seeds)', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-project-source-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DESIGN-PROJECT-SOURCE-ONE-1213',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-PROJECT-SOURCE-ONE-1213']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000);
