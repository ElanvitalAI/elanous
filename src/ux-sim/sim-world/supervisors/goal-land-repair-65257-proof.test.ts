import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as allScenarios } from './goal-fu-recovery-a3285cc67fe31bebbc45-21337-proof.js';

const simWorldScenarios = allScenarios.filter(scenario => scenario.id === 'GOAL-LAND-REPAIR-65257-PROOF');

test('recovery and main condition receipts work together', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-65257-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, scenarioId: 'proof', recorder: { event() {} } } as never)).toEqual({ ok: true }); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
