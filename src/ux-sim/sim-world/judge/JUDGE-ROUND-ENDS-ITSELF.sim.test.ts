import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './JUDGE-ROUND-ENDS-ITSELF.js';

test('JUDGE-ROUND-ENDS-ITSELF', async () => {
  const result = await simWorldScenarios[0]!.run({ world: 'judge', scenarioId: 'JUDGE-ROUND-ENDS-ITSELF', engine: 'legacy', seed: 1,
    universeRoot: mkdtempSync(join(tmpdir(), 'judge-round-ends-itself-')), random: () => 0.5,
    recorder: { event() {}, step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {}, wrapSeams: (x: unknown) => x, wrapClaimStore: (x: unknown) => x, finalize: () => ({ ok: true, dir: '' }) },
    device: () => { throw new Error('no device'); }, readProduct: () => '',
  } as never);
  expect(result).toEqual({ ok: true });
});
