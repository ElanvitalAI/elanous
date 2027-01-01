import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { runMission } from './sim-world/fleet/fleet-relay-mission-yield.js';

 test('land repair 61780 proof drives the mission race through the kernel', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61780-'));
  try {
    const result = await runSimWorlds({ stateRoot: root, runId: 'land-repair-61780', worldId: 'supervisors', only: 'GOAL-LAND-REPAIR-61780-PROOF', seed: 1, engine: 'both', isolate: 'inline', expectBaseFile: null });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('HQ claim and the newer blocked-claim relay both reach the real mission worker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-61780-relay-'));
  try {
    const result = await runMission(root, 'claim');
    expect(result.status).toBe('completed');
    expect(result.shipments).toEqual([{ content: 'Hello', exactHead: true }]);
    expect(result.prompts.length).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
