import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DOCS-BROKEN-FILE-HEALS: broken files show reason, repair proposal, keep original, and refuse non-text', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-broken-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DOCS-BROKEN-FILE-HEALS',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DOCS-BROKEN-FILE-HEALS']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000); // not-policy: SimKit 3-seed run with initial React/PWA import
