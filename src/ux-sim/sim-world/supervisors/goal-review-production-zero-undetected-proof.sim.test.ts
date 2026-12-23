import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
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
