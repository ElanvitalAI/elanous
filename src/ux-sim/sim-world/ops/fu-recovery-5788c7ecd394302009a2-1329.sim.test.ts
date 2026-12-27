import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-5788c7ecd394302009a2-1329.js';

test('FU recovery replacement retains the explicit pane stall state', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-5788-'));
  try {
    expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual(['FU-RECOVERY-5788C7ECD394302009A2-1329']);
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event: () => {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
