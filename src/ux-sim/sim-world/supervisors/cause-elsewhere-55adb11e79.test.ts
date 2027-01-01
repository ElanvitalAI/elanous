import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './cause-elsewhere-55adb11e79.js';
import { simWorldScenarios as repairProof } from './goal-land-repair-65613-proof.js';
import { simWorldScenarios as poolScenarios } from '../land/hsc-pool.js';
import { createSimWorldRecorder } from '../recorder.js';

test('the pool event receives the complete recorder and keeps its events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pool-recorder-'));
  const scene = simWorldScenarios[0]!;
  const event = poolScenarios.find((s) => s.id === 'ELAN-HSC-POOL-6-EVENT')!;
  const original = event.run;
  const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
  try {
    event.run = async (ctx) => {
      expect(typeof ctx.recorder.onProgress).toBe('function');
      expect(typeof ctx.recorder.nodeLifecycle).toBe('function');
      expect(typeof ctx.recorder.wrapSeams).toBe('function');
      expect(typeof ctx.recorder.wrapClaimStore).toBe('function');
      expect(typeof ctx.recorder.finalize).toBe('function');
      ctx.recorder.onProgress({ stage: 'probe', message: 'kept' });
      return original(ctx);
    };
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot: root,
      random: () => 0, recorder, device: () => { throw new Error('No device'); }, readProduct: () => { throw new Error('No product read'); } })).toEqual({ ok: true });
    expect(recorder.finalize({ world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null }).ok).toBe(true);
    const events = readFileSync(join(root, 'events.jsonl'), 'utf8');
    expect(events).toContain('probe');
    expect(events).toContain('hsc-pool-6');
    expect(events).toContain('cause-elsewhere-proof');
  } finally {
    event.run = original;
    rmSync(root, { recursive: true, force: true });
  }
// source: src/kit/elan-stem/pool-6.sim.test.ts:27
}, 120_000);

test('repair proof runs the pool and main recorder together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pool-proof-'));
  const scene = repairProof[0]!;
  const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
  try {
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot: root,
      random: () => 0, recorder, device: () => { throw new Error('No device'); }, readProduct: () => { throw new Error('No product read'); } })).toEqual({ ok: true });
    expect(recorder.finalize({ world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null }).ok).toBe(true);
    expect(readFileSync(join(root, 'walk.json'), 'utf8')).toContain('GOAL-LAND-REPAIR-65613-PROOF');
    expect(readFileSync(join(root, 'seam-calls.jsonl'), 'utf8')).toContain('value');
    expect(readFileSync(join(root, 'events.jsonl'), 'utf8')).toContain('land-repair-proof');
  } finally { rmSync(root, { recursive: true, force: true }); }
// source: src/kit/elan-stem/pool-6.sim.test.ts:27
}, 120_000);
