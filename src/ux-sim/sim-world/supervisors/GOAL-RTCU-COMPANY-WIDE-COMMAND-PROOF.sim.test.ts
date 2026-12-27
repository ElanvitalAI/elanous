import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './GOAL-RTCU-COMPANY-WIDE-COMMAND-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'company-command-'));
  const events: string[] = [];
  const recorder = createTestRecorder(name => events.push(name));
  try {
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw Error('No native device needed'); }, readProduct: productReader(import.meta.dir + '/../../../..', recorder, new Set()), recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual(['supervisors.company-command']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
