import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF.js';

for (const seed of [1, 2, 3]) test(`GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF seed ${seed}`, async () => {
  const universeRoot = mkdtempSync('/tmp/review-production-');
  try {
    let authorLookups: unknown;
    const recorder: Pick<SimWorldScenarioContext['recorder'], 'event'> = {
      event(kind, data) {
        if (kind === 'review-production') authorLookups = data?.authorLookups;
      },
    };
    const ctx = { seed, universeRoot, recorder } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(authorLookups).toEqual(seed === 1 ? [] : [101 + seed]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('supervisors pack loads the review production proof on a case-sensitive filesystem', async () => {
  const pack = loadSimWorldPack('supervisors', resolve(import.meta.dir, '../../worlds'));
  const matches = pack.scenarios.filter(item => item.id === 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF');
  expect(matches).toHaveLength(1);
  const row = matches[0];
  expect(row).toBeDefined();
  const modulePath = resolve(import.meta.dir, '../../../..', row!.module);
  expect(existsSync(modulePath)).toBe(true);
  expect(readdirSync(dirname(modulePath))).toContain(basename(modulePath));
  const loaded = await import(modulePath);
  expect(loaded.simWorldScenarios.some((item: { id: string }) => item.id === 'GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF')).toBe(true);
  const table = readSimWorldExpectTable(resolve(import.meta.dir, '../../worlds/sim-world-expect.json'));
  expect(table.entries['supervisors/GOAL-REVIEW-PRODUCTION-ZERO-UNDETECTED-PROOF']?.expect).toBe('green');
});
