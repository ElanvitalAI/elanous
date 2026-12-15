import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit desktop/DESIGN-BROWSER-SPLIT-TOGGLE: view remembered, selection round trip, unlinked refused with a reason', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-design-split-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'desktop/DESIGN-BROWSER-SPLIT-TOGGLE',
    seeds: [1, 2, 3, 4, 5],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  expect(result.receipt.runs.filter((run) => !run.ok).map(({ scene, firstDiff }) => ({ scene, firstDiff }))).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['DESIGN-BROWSER-SPLIT-TOGGLE', 'DESIGN-BROWSER-SPLIT-ROUNDTRIP']);
  expect(result.receipt.totals).toMatchObject({ runs: 10, pass: 10, failures: 0 });
}, 60_000); // 출처: 12-12 로컬 실측 — 5 seed × 2 엔진 SimKit 런이 차가운 첫 import 에서 5s 기본 한도를 넘김(장면 자체는 seed 당 ~15ms)
