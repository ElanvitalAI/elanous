import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './relay-spare-key-expired.js';

for (const s of simWorldScenarios) test(s.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'spare-key-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
