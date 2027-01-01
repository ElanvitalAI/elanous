import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/supervisors/goal-land-repair-63008-proof.js';
import type { SimWorldScenarioContext } from './sim-world/types.js';

test('scheduled jobs and main timer registry coexist through the real app path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-63008-'));
  try {
    const ctx = { universeRoot: root, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
