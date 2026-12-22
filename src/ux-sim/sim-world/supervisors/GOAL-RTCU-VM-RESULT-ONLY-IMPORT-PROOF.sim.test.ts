import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-VM-RESULT-ONLY-IMPORT-PROOF.js';

test('RTCU-VM-RESULT-ONLY-IMPORT: one file/config diff applied, all others unchanged', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vm-result-proof-'));
  const events: unknown[] = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    for (const scenario of simWorldScenarios) {
      expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1,
        universeRoot, random: () => 0, device: () => { throw Error('No device'); }, recorder })).toEqual({ ok: true });
    }
    expect(events).toHaveLength(2);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
