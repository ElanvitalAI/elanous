import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './same-cause-three-times.js';

test('a repair that met the same cause three times goes another way', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'same-cause-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
