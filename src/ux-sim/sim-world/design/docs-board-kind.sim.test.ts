import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DOCS-BOARD-KIND: board kind, creation, and 생각 lane before requirements', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-board-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DOCS-BOARD-KIND',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DOCS-BOARD-KIND']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000);

test('SimKit design/ELAN-ASK-RUN-2E7DDA6D-CC4B-4E97-9E7F-C01C55441A85-1-REST-OPEN resolves and passes', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-board-alias-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/ELAN-ASK-RUN-2E7DDA6D-CC4B-4E97-9E7F-C01C55441A85-1-REST-OPEN',
    seeds: [1],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['ELAN-ASK-RUN-2E7DDA6D-CC4B-4E97-9E7F-C01C55441A85-1-REST-OPEN']);
  expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
}, 60_000);
