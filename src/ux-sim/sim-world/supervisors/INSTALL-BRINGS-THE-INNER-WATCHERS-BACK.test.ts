import { test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './INSTALL-BRINGS-THE-INNER-WATCHERS-BACK.js';

test('the rail starts one outer watch only when HQ changes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rail-watch-'));
  try { await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);
