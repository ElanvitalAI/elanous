import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './A-MISSION-FOLDER-SHARES-ITS-FILES.js';

test('A-MISSION-FOLDER-SHARES-ITS-FILES', async () => {
  const universeRoot = mkdtempSync(join(realpathSync(tmpdir()), 'mission-folder-'));
  try {
    const ctx = { seed: 1, universeRoot, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
