import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit graph/WEAVE-PALETTE-NO-HQ-KITS-1213 normal palette: kit:* 0 · organ cards 0 · advanced brings them back (3 seeds)', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-palette-audience-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'graph/WEAVE-PALETTE-NO-HQ-KITS-1213',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['WEAVE-PALETTE-NO-HQ-KITS-1213']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000);
