import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './one-held-spot-stops-no-other.js';

test('one held spot does not stop the guardian', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'held-spot-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, seed: 1 } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
