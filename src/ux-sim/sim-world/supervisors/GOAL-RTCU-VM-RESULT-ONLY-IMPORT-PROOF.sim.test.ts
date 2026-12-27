import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './GOAL-RTCU-VM-RESULT-ONLY-IMPORT-PROOF.js';

test('RTCU-VM-RESULT-ONLY-IMPORT: one file/config diff applied, all others unchanged', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'vm-result-proof-'));
  const events: Array<{ name: string; data?: Readonly<Record<string, unknown>> }> = [];
  const recorder = createTestRecorder((name, data) => events.push(data === undefined ? { name } : { name, data }));
  try {
    for (const seed of [1, 2, 3]) for (const scenario of simWorldScenarios) {
      expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed,
        universeRoot, random: () => 0, device: () => { throw Error('No device'); }, readProduct: productReader(import.meta.dir + '/../../../..', recorder, new Set()), recorder })).toEqual({ ok: true });
    }
    expect(events).toHaveLength(6);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
