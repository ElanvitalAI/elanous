import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/goal-land-repair-66541-proof.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

test('cut and rehearsal execute in a disposable repository at the named worktree paths', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cut-command-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
