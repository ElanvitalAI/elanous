import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './GOAL-JUDGE-VIA-FLEET-BODY-PROOF.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';

test('judge fleet admission scene runs through both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-scene-'));
  try {
    const runId = 'judge-fleet-proof';
    const result = await simCli(['sim', 'world', 'run', 'supervisors', '--only', 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', '--engine', 'both', '--seed', '1', '--run-id', runId],
      { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000 });
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
    expect({ exitCode: result.exitCode, ok: summary.ok, failures: summary.scenarios.filter((row: { verdict: string }) => row.verdict !== 'pass').map((row: { diffFirstLine: string }) => row.diffFirstLine) }).toEqual({ exitCode: 0, ok: true, failures: [] });
    expect(summary.scenarios.map((row: {engine: string; verdict: string}) => `${row.engine}:${row.verdict}`).sort()).toEqual(['graph:pass', 'legacy:pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('scenario entry returns a promise with its real outcome', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-promise-'));
  try {
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', seed: 1,
      engine: 'legacy', universeRoot: root, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', engine: 'legacy', seed: 1 }), event() {} },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const result = simWorldScenarios[0]!.run(ctx);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scenario returns an unknown recorder error and restores every changed environment value', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-unknown-'));
  const keys = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'] as const;
  const before = keys.map(key => process.env[key]);
  try {
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', seed: 1,
      engine: 'legacy', universeRoot: root, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', engine: 'legacy', seed: 1 }), event() { throw 'unknown'; } },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.diff).toBe('unknown');
    expect(keys.map(key => process.env[key])).toEqual(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scenario preserves recorder failure and restores environment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-error-'));
  const before = process.env.RESOURCE_FACTS_LEDGER;
  try {
    const ctx: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', seed: 1,
      engine: 'legacy', universeRoot: root, recorder: { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF', engine: 'legacy', seed: 1 }), event() { throw new Error('recorder failed'); } },
      random: () => 0, device: () => { throw new Error('unexpected device'); },
      readProduct: () => { throw new Error('unexpected product read'); },
    };
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.diff).toContain('recorder failed');
    expect(process.env.RESOURCE_FACTS_LEDGER).toBe(before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
