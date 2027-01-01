import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './COPILOT-JUDGE-READS-A-FOLDER.js';

test('supervisors/COPILOT-JUDGE-READS-A-FOLDER', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-folder-scene-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
