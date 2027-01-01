import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './repair-hears-the-newest-red.js';

test('the next repair of a pull request is told what is red now', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'newest-red-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
