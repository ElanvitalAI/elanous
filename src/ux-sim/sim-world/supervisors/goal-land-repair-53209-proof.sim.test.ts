import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './goal-land-repair-53209-proof.js';

test('SimKit runs GOAL-LAND-REPAIR-53209-PROOF green across seeds 1..3', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-land-repair-53209-'));
  try {
    const result = await runSimKit({
      ref: 'supervisors/GOAL-LAND-REPAIR-53209-PROOF',
      seeds: [1, 2, 3],
      engine: 'both',
      isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['GOAL-LAND-REPAIR-53209-PROOF']);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 300_000);

test('E1: mid-scene failure cleans up opened resources in finally and re-runs green in the same process', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-53209-e1-'));
  try {
    const scene = simWorldScenarios[0]!;
    await expect(
      scene.run({
        universeRoot,
        seed: 1,
        recorder: {
          event() {
            throw new Error('simulated mid-scene failure');
          },
        },
      } as never),
    ).rejects.toThrow('simulated mid-scene failure');
    expect(readdirSync(universeRoot)).toEqual([]);
    expect(existsSync(join(universeRoot, 'land-repair-53209-1'))).toBe(false);

    const second = await scene.run({
      universeRoot,
      seed: 1,
      recorder: { event() {} },
    } as never);
    expect(second).toEqual({ ok: true });
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
