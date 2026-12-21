import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-FIX-PR-DEDUPE-PROOF.js';
import { admitRepairs, cleanup, repairKey, publishRepair } from '../../../land-graph/train/repair-pr.js';

test('LAND reports through placement, publication, harvest and landing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('count unmarked drafts and in-flight missions, preserve distinct name-diff keys', () => {
  const a = repairKey('a.test.ts > first'), b = repairKey('a.test.ts > second');
  expect(a).not.toBe(b);
  expect(a).not.toBe(repairKey('b.test.ts > first'));
  const p = { number: 1, head: 'head', body: '', branch: 'fleet/main-red-old', draft: true };
  const admit = admitRepairs([p], [a], 3);
  expect([admit(a), admit(b), admit(b), admit('third')]).toEqual([false, true, false, false]);
  const fail = (): never => { throw Error('Unexpected write'); };
  expect(() => publishRepair(a, '', { open: () => [p], check: fail, push: fail, close: fail, create: fail }, 1)).toThrow('cap');
  expect(cleanup([p, { ...p, number: 2 }], [])).toEqual([]);
  expect(cleanup([p, { ...p, number: 2 }], ['1,2'])[0]?.p.number).toBe(2);
  expect(() => cleanup([p], ['1,1'])).toThrow('Overlapping');
});
