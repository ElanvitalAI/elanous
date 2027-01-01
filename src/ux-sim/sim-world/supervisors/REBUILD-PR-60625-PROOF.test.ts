import { describe, expect, mock, test } from 'bun:test';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const originals: SimWorldScenario[] = [];
mock.module('../land/weave-direct-land-git-test-reads-both.js', () => ({ simWorldScenarios: originals }));
const { simWorldScenarios } = await import('./REBUILD-PR-60625-PROOF.js');
const scenario = simWorldScenarios[0]!;
const ctx = {} as SimWorldScenarioContext;

describe('rebuild proof delegates the original scene', () => {
  test('reports a missing original with a diff', async () => {
    originals.length = 0;
    expect(await scenario.run(ctx)).toEqual({ ok: false, reason: 'Original direct-land scene is missing', diff: 'Original direct-land scene is missing' });
  });

  test('passes the context and original failure through', async () => {
    const failure = { ok: false, reason: 'guard failed', diff: 'observed failure' } as const;
    originals.splice(0, originals.length, {
      id: 'WEAVE-DIRECT-LAND-GIT-TEST-READS-BOTH', title: 'original',
      async run(received) { expect(received).toBe(ctx); return failure; },
    });
    expect(await scenario.run(ctx)).toEqual(failure);
  });
});
