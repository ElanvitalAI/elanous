import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './body-end-harvest.js';

for (const s of simWorldScenarios) test(s.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'body-end-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
