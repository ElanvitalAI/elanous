import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { simWorldScenarios } from './SESSION-KEEPS-ITS-ACCOUNT.js';

for (const s of simWorldScenarios) test(s.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'session-account-'));
  try { expect(await s.run({ universeRoot, recorder: { event: () => {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30_000);
