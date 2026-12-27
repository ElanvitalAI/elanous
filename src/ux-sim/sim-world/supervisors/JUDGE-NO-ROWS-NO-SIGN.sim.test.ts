import { productReader } from '../product-files.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestRecorder } from '../test-support.js';
import { simWorldScenarios } from './JUDGE-NO-ROWS-NO-SIGN.js';

const scenario = simWorldScenarios[0];
if (!scenario) throw new Error('judge no-rows scenario is missing');

test(scenario.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-no-rows-'));
  try {
    const recorder = createTestRecorder();
    expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: productReader(import.meta.dir + '/../../../..', recorder, new Set()), recorder })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
