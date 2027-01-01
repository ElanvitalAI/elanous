import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { simWorldScenarios } from './promise-kept-win-receipt-plan-batch.js';

test('land pack registers the promised scene module', () => {
  const pack = parse(require('node:fs').readFileSync(new URL('../../worlds/packs/land/PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH.yaml', import.meta.url), 'utf8'));
  expect(pack.world).toBe('land');
  expect(pack.scenarios).toContainEqual({ id: 'PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH', module: 'src/ux-sim/sim-world/land/promise-kept-win-receipt-plan-batch.ts' });
});

test('PROMISE-KEPT-WIN-RECEIPT-PLAN-BATCH proves the batch and preservation scene for seeds 1..3', async () => {
  for (const seed of [1, 2, 3]) {
    const root = mkdtempSync(join(tmpdir(), `win-receipt-plan-batch-${seed}-`));
    const recorder = new Proxy({}, { get: () => () => undefined });
    try {
      const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder, seed } as never);
      if (!result.ok) throw Error(`seed ${seed}: ${JSON.stringify(result)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
