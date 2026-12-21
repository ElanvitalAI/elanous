import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-SPOT-RECLAIM-DEDUPE-LAG-PROOF.js';

test('supervisors/GOAL-SPOT-RECLAIM-DEDUPE-LAG-PROOF confirms reclaim by probe three and ignores isolated failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-dedupe-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  }
  finally { rmSync(root, { recursive: true, force: true }); }
});
