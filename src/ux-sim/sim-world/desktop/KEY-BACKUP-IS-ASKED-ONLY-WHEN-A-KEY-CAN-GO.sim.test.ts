import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './KEY-BACKUP-IS-ASKED-ONLY-WHEN-A-KEY-CAN-GO.js';

test('backup eligibility scene, seeds 1..3 and 42', async () => {
  const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
  for (const seed of [1, 2, 3, 42]) for (const scenario of simWorldScenarios) {
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed, universeRoot: tmpdir(), random: () => 0,
      device: () => { throw new Error('no device'); }, readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()), recorder })).toEqual({ ok: true });
  }
});

test('E1: throwing inside C1 restores opened resources and next run in same process is green', async () => {
  let threw = false;
  const throwingRecorder = {
    event(name: string) {
      if (!threw && name === 'backup.c1.non_exportable_skipped') {
        threw = true;
        throw new Error('synthetic C1 failure');
      }
    },
  } as unknown as SimWorldScenarioContext['recorder'];
  const ctx = (recorder: SimWorldScenarioContext['recorder']): SimWorldScenarioContext => ({
    world: 'desktop', scenarioId: 'KEY-BACKUP-IS-ASKED-ONLY-WHEN-A-KEY-CAN-GO', engine: 'legacy', seed: 1,
    universeRoot: tmpdir(), random: () => 0,
    device: () => { throw new Error('no device'); },
    readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
    recorder,
  });
  await expect(simWorldScenarios[0]!.run(ctx(throwingRecorder))).rejects.toThrow('synthetic C1 failure');
  expect(await simWorldScenarios[0]!.run(ctx({ event() {} } as unknown as SimWorldScenarioContext['recorder']))).toEqual({ ok: true });
});
