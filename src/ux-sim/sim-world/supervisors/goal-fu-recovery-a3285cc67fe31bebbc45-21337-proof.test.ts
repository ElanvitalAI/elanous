import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-fu-recovery-a3285cc67fe31bebbc45-21337-proof.js';

test('harvest retains failures while leaving a valid repair cause to autopsy', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'proof', recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
