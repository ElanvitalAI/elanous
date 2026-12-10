import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-elan-gap-run-doctor-445d1ec56bae45f8-proof.js';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('GOAL-ELAN-GAP-RUN-DOCTOR-445D1EC56BAE45F8-PROOF: closed choice table offers retry-loop for 60m+ dead and first-failure loops without naming missing organ', async () => {
  const root = mkdtempSync(`${tmpdir()}/goal-elan-gap-rd-`);
  roots.push(root);
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = {
    event(name: string, data: unknown) { events.push({ name, data }); },
  } as SimWorldScenarioContext['recorder'];
  const result = await simWorldScenarios[0]!.run({
    world: 'supervisors',
    scenarioId: 'GOAL-ELAN-GAP-RUN-DOCTOR-445D1EC56BAE45F8-PROOF',
    engine: 'legacy',
    seed: 1,
    universeRoot: root,
    random: () => 0,
    device: () => { throw new Error('Unexpected device access'); },
    recorder,
  });
  expect(result).toEqual({ ok: true });
  expect(events.find((e) => e.name === 'run-doctor.retry-loop.table')?.data).toMatchObject({
    promptsCount: 1,
    hasAllTargets: true,
    missingReported: [],
    kpiBefore: 0,
    kpiAfter: 1,
  });
});
