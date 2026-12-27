import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './APPROVAL-ENDS-AT-ITS-COMMIT.js';

test('an ask by name does not carry a security file past the answered question', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'approval-ends-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
