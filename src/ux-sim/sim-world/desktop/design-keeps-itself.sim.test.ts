import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './design-keeps-itself.js';

for (const seed of [1, 2]) test(`An unsaved drawing comes back after the app died, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'design-keeps-itself-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
