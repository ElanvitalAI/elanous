import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './JUDGE-ROUND-SHORT.js';

for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2]) {
  test(`JUDGE-ROUND-SHORT (${engine}, seed ${seed})`, async () => {
    const result = await simWorldScenarios[0]!.run({
      world: 'judge', scenarioId: 'JUDGE-ROUND-SHORT', engine, seed, universeRoot: mkdtempSync(join(tmpdir(), 'judge-round-short-')),
      random: () => 0.5, recorder: { event() {}, step() {}, seam() {}, onNodeEntry() {}, onProgress() {}, nodeLifecycle() {}, wrapSeams: (x: unknown) => x, wrapClaimStore: (x: unknown) => x, finalize: () => ({ ok: true, dir: '' }) },
      device: () => { throw new Error('no device'); }, readProduct: () => '',
    } as never);
    expect(result).toEqual({ ok: true });
  }, 120_000);
}
