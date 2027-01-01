import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit design/DOCS-MAP-QUIET: a map of 20 documents and 60 links keeps its names off the cards', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-docs-map-quiet-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'design/DOCS-MAP-QUIET',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DOCS-MAP-QUIET']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 60_000); // 출처: 12-12 로컬 실측 — 5 seed × 2 엔진 SimKit 런이 차가운 첫 import 에서 5s 기본 한도를 넘김(장면 자체는 seed 당 ~15ms)
