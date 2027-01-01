import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { simWorldScenarios } from './land-kpi-target-from-targets.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('refusal check failure cleans its universe and a same-process rerun passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-kpi-cleanup-'));
  const card = resolve(import.meta.dir, '../../../../graphs/loop-agents/train-manager/agent.yaml');
  const original = readFileSync(card, 'utf8');
  const changed = original.replace('name: land_refusal_top1_cleared_1h, tier: primary', 'name: land_refusal_top1_cleared_1h, tier: info');
  expect(changed).not.toBe(original);
  const ctx = { universeRoot: root, seed: 1, engine: 'legacy', recorder: { event() {} } } as any;
  try {
    writeFileSync(card, changed);
    const failed = await simWorldScenarios[0]!.run(ctx);
    expect(failed.ok, JSON.stringify(failed)).toBe(false);
    expect(JSON.stringify(failed)).toContain('land_refusal_top1_cleared_1h tier=info (expected primary)');
    expect(existsSync(join(root, 'land-kpi-legacy-s1'))).toBe(false);
  } finally {
    writeFileSync(card, original);
  }
  try {
    const rerun = await simWorldScenarios[0]!.run(ctx);
    expect(rerun.ok, JSON.stringify(rerun)).toBe(true);
    expect(existsSync(join(root, 'land-kpi-legacy-s1'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const seed of [1, 2, 3]) {
  test(`LAND-KPI-TARGET-FROM-TARGETS shipped scene, seed ${seed}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-kpi-scene-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', seed, engine: 'both', only: 'LAND-KPI-TARGET-FROM-TARGETS', stateRoot: root, runId: `land-kpi-${seed}`, expectBaseFile: null, isolate: 'inline' });
      expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240_000);
}
