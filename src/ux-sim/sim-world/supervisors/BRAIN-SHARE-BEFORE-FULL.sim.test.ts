import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './BRAIN-SHARE-BEFORE-FULL.js';

for (const s of simWorldScenarios) test(s.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'share-'));
  try { expect(await s.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
