import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-JUDGE-VIA-FLEET-BODY-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

test('judge fleet supervisor keeps its async outcome contract on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-repair-'));
  try {
    const scenario: SimWorldScenario = simWorldScenarios[0]!;
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: scenario.id, seed: 1,
      engine: 'legacy', universeRoot: root, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 }), event() { throw new Error('repair recorder failure'); } },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const outcome = scenario.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toMatchObject({ ok: false, diff: expect.stringContaining('repair recorder failure') });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('judge fleet supervisor reports an inaccessible universe as a promised failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-universe-'));
  const blocked = join(root, 'not-a-directory');
  writeFileSync(blocked, 'occupied');
  const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'] as const;
  const before = keys.map(key => process.env[key]);
  try {
    const scenario = simWorldScenarios[0]!;
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: scenario.id, seed: 1,
      engine: 'legacy', universeRoot: blocked, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 }), event() { throw new Error('unexpected recorder'); } },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const result = scenario.run(ctx);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toMatchObject({ ok: false, diff: expect.stringMatching(/ENOTDIR|EEXIST/) });
    expect(keys.map(key => process.env[key])).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('judge fleet supervisor keeps a promised success outcome and restores its environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-success-'));
  const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'] as const;
  const before = keys.map(key => process.env[key]);
  try {
    const scenario: SimWorldScenario = simWorldScenarios[0]!;
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: scenario.id, seed: 1,
      engine: 'legacy', universeRoot: root, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scenario.id, engine: 'legacy', seed: 1 }), event() {} },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const outcome = scenario.run(ctx);
    expect(outcome).toBeInstanceOf(Promise);
    expect(await outcome).toEqual({ ok: true });
    expect(keys.map(key => process.env[key])).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
