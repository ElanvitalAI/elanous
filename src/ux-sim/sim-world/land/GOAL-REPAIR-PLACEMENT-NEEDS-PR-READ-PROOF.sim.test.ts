import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { ownerScene, placementScene } from './GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('SimKit land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF is registered green and passes on 3 seeds', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.yaml'), 'utf8')).toContain('id: GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF']?.expect).toBe('green');
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-repair-placement-'));
  tempDirs.push(parent);
  const result = await runSimKit({
    ref: 'land/GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF',
    seeds: [1, 2, 3],
    isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent,
    publish: () => null,
    sourceHead: null,
  });
  if (result.receipt.verdict !== 'green') {
    const dbg = mkdtempSync(join(tmpdir(), 'sim-land-repair-placement-dbg-'));
    tempDirs.push(dbg);
    console.error(JSON.stringify({ ...(await placementScene(join(dbg, 'p'))).observed, ...(await ownerScene(join(dbg, 'o'))).observed }, null, 1).slice(0, 8000));
  }
  expect(result.receipt.why).toEqual([]);
  expect(result.receipt.verdict).toBe('green');
  expect(result.receipt.scenes).toEqual(['GOAL-REPAIR-PLACEMENT-NEEDS-PR-READ-PROOF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
}, 240_000);
