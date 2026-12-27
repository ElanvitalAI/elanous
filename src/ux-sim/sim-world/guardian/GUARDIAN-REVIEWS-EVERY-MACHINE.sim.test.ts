import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GUARDIAN-REVIEWS-EVERY-MACHINE.js';

test('machine review scene, two seeds', async () => {
  const scratch = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  for (const seed of [1, 2]) {
    const runDir = mkdtempSync(join(scratch, 'guardian-machine-review-'));
    try {
      const { rows } = await runSimWorldPackInProcess({ world: 'guardian', only: 'GUARDIAN-REVIEWS-EVERY-MACHINE', runDir, seed, engine: 'legacy', packRoot: SIM_WORLD_PACK_ROOT, expectBaseFile: null, expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/guardian/GUARDIAN-REVIEWS-EVERY-MACHINE.json') });
      expect(rows.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  }
});

for (const seed of [1, 2]) test(`GUARDIAN-REVIEWS-EVERY-MACHINE seed ${seed}`, async () => {
  const ctx = { seed, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
}, 60_000);
