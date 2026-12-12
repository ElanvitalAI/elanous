import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

setDefaultTimeout(240_000);
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DESIGN-ONE-LINE-TO-LINK-SCENE: one line → 2 drafts → pick → apply-to-code → one link · provider failure → needs-human (10 seeds)', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-one-line-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DESIGN-ONE-LINE-TO-LINK-SCENE',
    seeds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    engine: 'legacy',
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-ONE-LINE-TO-LINK-SCENE']);
  expect(result.receipt.totals).toMatchObject({ runs: 10, pass: 10, failures: 0 });
});
