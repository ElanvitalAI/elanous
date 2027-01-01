import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as proofScenarios } from './GOAL-LAND-REPAIR-61549-PROOF.js';
import { simWorldScenarios } from './case-repair-8f82dc19-5343-1-rest-w2.js';

test('both saved-cut repair scenarios run through harvest', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'saved-cut-repair-'));
  try {
    await proofScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('death and recognized cut reasons survive real harvest safely', async () => {
  const row = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/case-repair-8f82dc19-5343-1-rest-w2.json'), 'utf8'));
  expect(row.entries['supervisors/CASE-REPAIR-8F82DC19-5343-1-REST-W2'].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'case-repair-w2-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
