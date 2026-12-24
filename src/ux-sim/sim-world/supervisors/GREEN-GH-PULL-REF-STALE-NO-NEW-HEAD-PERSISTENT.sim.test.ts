import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GREEN-GH-PULL-REF-STALE-NO-NEW-HEAD-PERSISTENT.js';
test('persistent-retry-delay: wait before rereading a still mismatched head', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'green-review-delay-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60000);
