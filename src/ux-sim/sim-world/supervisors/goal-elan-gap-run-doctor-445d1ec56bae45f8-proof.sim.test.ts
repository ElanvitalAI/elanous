import { productReader } from '../product-files.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createTestRecorder, type SimWorldTestEvent } from '../test-support.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-445d1ec56bae45f8-proof.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('GOAL-ELAN-GAP-RUN-DOCTOR-445D1EC56BAE45F8-PROOF: closed choice table offers retry-loop for 60m+ dead and first-failure loops without naming missing organ', async () => {
  const root = mkdtempSync(`${tmpdir()}/goal-elan-gap-rd-`);
  roots.push(root);
  const events: SimWorldTestEvent[] = [];
  const recorder = createTestRecorder((name, data) => events.push(data === undefined ? { name } : { name, data }));
  const scenario = simWorldScenarios[0];
  if (!scenario) throw new Error('run doctor scenario is missing');
  const result = await scenario.run({
    world: 'supervisors',
    scenarioId: 'GOAL-ELAN-GAP-RUN-DOCTOR-445D1EC56BAE45F8-PROOF',
    engine: 'legacy',
    seed: 1,
    universeRoot: root,
    random: () => 0,
    device: () => { throw new Error('Unexpected device access'); },
    readProduct: productReader(import.meta.dir + "/../../../..", recorder, new Set()), recorder,
  });
  expect(result).toEqual({ ok: true });
  const tableEvent = events.find((event) => event.name === 'run-doctor.retry-loop.table');
  if (!tableEvent) throw new Error('run doctor retry-loop table event was not recorded');
  expect(tableEvent.data).toMatchObject({
    promptsCount: 1,
    hasAllTargets: true,
    missingReported: [],
    kpiBefore: 0,
    kpiAfter: 1,
  });
});
