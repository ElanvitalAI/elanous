import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reclaimLossScenario, simWorldScenarios } from './GATE-JOB-RECLAIM-LOSS-LEDGER.js';
import { createSimWorldRecorder } from '../recorder.js';

test('a throw in the loss-command check cleans up and the scene runs again in the same process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-scene-'));
  const scenario = simWorldScenarios[0]!;
  const cwd = process.cwd();
  const env = { ...process.env };
  const context = {
    world: 'ops', scenarioId: scenario.id, seed: 1, engine: 'legacy' as const, universeRoot: root,
    recorder: createSimWorldRecorder({ dir: join(root, 'rec'), world: 'ops', scenario: scenario.id, seed: 1, engine: 'legacy' }),
    random: () => 0.5, device: <T>(): T => { throw new Error('no devices'); },
    readProduct: () => { throw new Error('unexpected product read'); },
  };
  let calls = 0;
  const throwing = reclaimLossScenario(async (args, options) => {
    calls++;
    expect(args).toEqual(['--config-dir', join(root, 'notice-door'), 'job', 'losses', '2026-06-12', '--json']);
    expect(options?.stateRoot).toBe(join(root, 'notice-door'));
    expect(existsSync(join(root, 'notice-door', 'gate-desk', 'events.jsonl'))).toBe(true);
    throw new Error('synthetic loss command failure');
  });
  try {
    await expect(throwing.run(context)).rejects.toThrow('synthetic loss command failure');
    expect(calls).toBe(1);
    expect(existsSync(join(root, 'notice-door'))).toBe(false);
    expect(process.cwd()).toBe(cwd);
    expect({ ...process.env }).toEqual(env);
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(existsSync(join(root, 'notice-door'))).toBe(false);
    expect(process.cwd()).toBe(cwd);
    expect({ ...process.env }).toEqual(env);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
