import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures } from '../failure-inbox/index.js';
import { rig } from '../../ux-sim/sim-world/fleet/spot-edge-conductor.js';
import { nodeHarvest } from './graph-nodes.js';

test('229 equal failures from real batch reads make one case, one letter and one P0 cell', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-mass-'));
  let still: { mockRestore(): void } | undefined;
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const at = new Date('2026-12-27T00:00:00Z');
    // This test is about one case for a whole mass. The few seconds one round may spend are measured in harvest-tells-once.test.ts.
    still = spyOn(Date, 'now').mockReturnValue(+at);
    const letters = new Map<string, string>();
    const inputs = new Map<string, string[]>();
    const r = rig(dir, 'G', () => false, {
      readBatch: (_host, id) => JSON.stringify({ plan: { slots: { slots: 2 } }, envelopes: inputs.get(id)!.map(goal => ({ id: goal, state: 'failed', summary: 'HQ relay mission: goal heading is missing' })) }),
      mail: (key, _from, _to, body) => { if (!letters.has(key)) letters.set(key, body); return true; },
    });
    r.hosts = Array.from({ length: 32 }, (_, i) => `host-${i}`);
    const initial = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
    const template = initial.goals.G;
    const batches: Record<string, object> = {}, goals: Record<string, object> = {};
    for (let i = 0; i < 139; i++) {
      const batch = `b${i}`, host = r.hosts[i % 32]!;
      const ids = i < 90 ? [`G${i}a`, `G${i}b`] : [`G${i}a`];
      inputs.set(batch, ids);
      batches[batch] = { id: batch, host, goals: ids, state: 'placed', at: at.toISOString(), executionPath: 'capsule' };
      for (const id of ids) goals[id] = { ...template, id, title: id, status: 'placed', batch, host };
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
    nodeHarvest(r.d(at), undefined, new Set(inputs.keys()));
    nodeHarvest(r.d(new Date(+at + 60_000)), undefined, new Set(inputs.keys()));
    const rows = failures(root);
    expect(rows.map(row => row.count)).toEqual([229]);
    expect([...letters.keys()].filter(k => k.startsWith('fleet-failure-case:'))).toHaveLength(1);
    const cells: { priority?: string }[] = [];
    promoteRepeatFailures(root, +at + 60_000, (_version, cell) => cells.push(cell));
    expect(cells.map(cell => cell.priority)).toEqual(['P0']);
  } finally { still?.mockRestore(); rmSync(root, { recursive: true, force: true }); }
}, 360_000);

test('harvest retries inbox delivery after three unavailable ticks without duplicate counts', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-inbox-'));
  try {
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const r = rig(dir, 'G', () => false);
    const at = new Date('2026-12-27T00:00:00Z');
    const batches = Object.fromEntries(Array.from({ length: 3 }, (_, i) => [`b${i}`, {
      id: `b${i}`, host: `host-${i}`, goals: [`g${i}`], state: 'harvested', at: at.toISOString(), finishedAt: at.toISOString(),
      outcomes: [{ goal: `g${i}`, class: 'agent-fail', reason: 'HQ relay mission: goal heading is missing', body: 'child-harness' }],
    }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches, pregates: {} }));
    const blocked = join(root, 'failure-inbox.jsonl');
    mkdirSync(blocked);
    for (let i = 0; i < 3; i++) nodeHarvest(r.d(new Date(+at + i * 60_000)));
    rmSync(blocked, { recursive: true });
    nodeHarvest(r.d(new Date(+at + 180_000)));
    nodeHarvest(r.d(new Date(+at + 240_000)));
    expect(failures(root).map(row => row.count)).toEqual([3]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
