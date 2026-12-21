import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { runSimWorlds } from '../kernel.js';

test('elan-organ supervisor allows normal runs, fails closed on faults and records a repeat-frame card', async () => {
  const ref = resolveSimKitPackRef('elan-organ/RTCU-ELAN-SUPERVISOR');
  expect(resolveSimKitPackRef('RTCU-ELAN-SUPERVISOR')).toMatchObject({
    world: 'elan', scenes: ['RTCU-ELAN-SUPERVISOR'],
  });
  expect(ref.kind).toBe('shard');
  expect(ref.world).toBe('elan-organ');
  expect(ref.scenes).toEqual(['RTCU-ELAN-ORGAN-SUPERVISOR']);
  const stateRoot = mkdtempSync(join(tmpdir(), 'elan-organ-supervisor-'));
  try {
    const result = await runSimWorlds({
      worldId: ref.world, only: ref.scenes[0]!, engine: 'graph', seed: 1,
      stateRoot, expectBaseFile: null, isolate: 'inline', runId: 'supervisor-proof',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['RTCU-ELAN-ORGAN-SUPERVISOR', 'pass'],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.find(event => event.kind === 'rtcu-sup.normal')?.data).toEqual({
      outcome: 'done', rows: ['computer-use.attach', 'computer-use.clocks'],
    });
    expect(events.find(event => event.kind === 'rtcu-sup.stops')?.data.stops).toContainEqual({
      kind: 'immune', outcome: 'needs-human', reason: 'supervisor: immune-preblock', calls: 0,
    });
    expect(events.find(event => event.kind === 'rtcu-sup.fail-closed')?.data.faults).toEqual([
      ['failed', 'supervisor failed', 0],
      ['failed', 'supervisor failed', 0],
      ['failed', 'supervisor failed', 0],
    ]);
    const stop = events.find(event => event.kind === 'rtcu-sup.universe')?.data;
    expect(stop).toMatchObject({ outcome: 'needs-human', card: 'repeat-frame' });
    expect(stop.runId).toBeTruthy();
    expect(stop.cardRun).toBe(stop.runId);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);

test('the #47977 proof pack lands once only after the repaired head has a green receipt', async () => {
  const ref = resolveSimKitPackRef('supervisors/GOAL-LAND-REPAIR-47977-PROOF');
  const stateRoot = mkdtempSync(join(tmpdir(), 'supervisor-landing-'));
  try {
    const result = await runSimWorlds({
      worldId: ref.world, only: ref.scenes[0]!, engine: 'graph', seed: 1,
      stateRoot, expectBaseFile: null, isolate: 'inline', runId: 'landing-proof',
    });
    expect(result.scenarios.map(row => [row.scenario, row.expected, row.verdict])).toEqual([
      ['GOAL-LAND-REPAIR-47977-PROOF', 'green', 'pass'],
    ]);
    const events = readFileSync(join(result.scenarios[0]!.dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    expect(events.find(event => event.kind === 'rtcu-sup.landing')?.data).toEqual({
      red: 'baseline-failing-focused', refusal: 'no-receipt', stale: 'stale-head',
      conflict: 'merge-conflict', postMergeRed: 'baseline-failing-focused', merges: 1, violations: [],
    });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60000);
