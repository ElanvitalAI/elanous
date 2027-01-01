import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';

test('batch memory stop and short room repair runs through the supervisors kernel', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-59768-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'proof',
      worldId: 'supervisors',
      only: 'BATCH-MEMORY-STOP-AND-SHORT-ROOM',
      seed: 1,
      engine: 'graph',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios).toEqual([
      expect.objectContaining({ scenario: 'BATCH-MEMORY-STOP-AND-SHORT-ROOM', verdict: 'pass' }),
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);

import { simWorldScenarios as supervisorScenarios } from '../src/ux-sim/sim-world/supervisors/batch-memory-stop-and-short-room.js';
import { simWorldScenarios as batchScenarios } from '../src/ux-sim/sim-world/fleet/GOAL-BATCH-MEMORY-AND-ROOM-PROOF.js';
import { simWorldScenarios as serverScenarios } from '../src/ux-sim/sim-world/fleet/memory-stop-larger-server.js';
import type { SimWorldScenarioContext } from '../src/ux-sim/sim-world/types.js';

test('supervisor records the actual failure diff and stops in either prerequisite group', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59768-failure-'));
  const scenarios = [...batchScenarios, ...serverScenarios];
  const original = scenarios.map(s => s.run);
  try {
    for (const [target, kind] of [[batchScenarios[0]!, 'batch-memory-and-room'], [serverScenarios[0]!, 'memory-stop-larger-server']] as const) {
      const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
      let afterFailure = false;
      for (const scenario of scenarios) {
        scenario.run = async () => {
          if (scenario === target) {
            afterFailure = true;
            return { ok: false, diff: 'observed mismatch', reason: 'specific failure' };
          }
          if (afterFailure) throw new Error('a prerequisite ran after failure');
          return { ok: true };
        };
      }
      const ctx = { universeRoot: root, recorder: { event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind: name, data }) } } as SimWorldScenarioContext;
      const outcome = await supervisorScenarios[0]!.run(ctx);
      expect(outcome).toEqual({ ok: false, diff: 'observed mismatch', reason: 'specific failure' });
      expect(events.at(-1)).toEqual({ kind, data: { id: target.id, ok: false, detail: 'observed mismatch' } });
      expect(events.some(event => event.kind === 'simkit.metric')).toBe(false);
    }
  } finally {
    scenarios.forEach((scenario, i) => { scenario.run = original[i]!; });
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisor preserves an empty failure diff rather than replacing it with the reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59768-empty-diff-'));
  const target = batchScenarios[0]!;
  const original = target.run;
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  try {
    target.run = async () => ({ ok: false, diff: '', reason: 'empty observed diff' });
    const ctx = { universeRoot: root, recorder: { event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind: name, data }) } } as SimWorldScenarioContext;
    const outcome = await supervisorScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: false, diff: '', reason: 'empty observed diff' });
    expect(events).toEqual([{ kind: 'batch-memory-and-room', data: { id: 'GOAL-BATCH-MEMORY-AND-ROOM-PROOF', ok: false, detail: '' } }]);
  } finally {
    target.run = original;
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisor refuses a missing prerequisite rather than reporting success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59768-missing-'));
  const scenarios = batchScenarios as Array<(typeof batchScenarios)[number]>;
  const missing = scenarios.shift()!;
  const events: string[] = [];
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as SimWorldScenarioContext;
    const outcome = await supervisorScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: false, diff: 'missing prerequisite scenario: GOAL-BATCH-MEMORY-AND-ROOM-PROOF', reason: 'scenario GOAL-BATCH-MEMORY-AND-ROOM-PROOF not found' });
    expect(events).toEqual([]);
  } finally {
    scenarios.unshift(missing);
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisor records empty failure detail and the metric after all prerequisites pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59768-success-'));
  const scenarios = [...batchScenarios, ...serverScenarios];
  const original = scenarios.map(s => s.run);
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  try {
    scenarios.forEach(scenario => { scenario.run = async () => ({ ok: true }); });
    const ctx = { universeRoot: root, recorder: { event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind: name, data }) } } as SimWorldScenarioContext;
    const outcome = await supervisorScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter(event => event.kind !== 'simkit.metric').every(event => event.data?.detail === undefined)).toBe(true);
    expect(events.at(-1)).toEqual({ kind: 'simkit.metric', data: { name: 'batch_memory_stop_and_short_room_checks_passed', value: 13 } });
  } finally {
    scenarios.forEach((scenario, i) => { scenario.run = original[i]!; });
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisor refuses a missing larger-server prerequisite rather than reporting success', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-59768-missing-larger-'));
  const originalBatch = batchScenarios.map(s => s.run);
  const servers = serverScenarios as Array<(typeof serverScenarios)[number]>;
  const missing = servers.shift()!;
  const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
  try {
    batchScenarios.forEach(scenario => { scenario.run = async () => ({ ok: true }); });
    const ctx = { universeRoot: root, recorder: { event: (name: string, data?: Readonly<Record<string, unknown>>) => events.push({ kind: name, data }) } } as SimWorldScenarioContext;
    const outcome = await supervisorScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: false, diff: 'missing prerequisite scenario: MEMORY-STOP-LARGER-SERVER', reason: 'scenario MEMORY-STOP-LARGER-SERVER not found' });
    expect(events.some(event => event.kind === 'simkit.metric')).toBe(false);
  } finally {
    servers.unshift(missing);
    batchScenarios.forEach((scenario, i) => { scenario.run = originalBatch[i]!; });
    rmSync(root, { recursive: true, force: true });
  }
});
