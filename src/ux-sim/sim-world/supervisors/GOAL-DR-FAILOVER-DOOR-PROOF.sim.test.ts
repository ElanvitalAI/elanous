import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { doorProof, simWorldScenarios } from './GOAL-DR-FAILOVER-DOOR-PROOF.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'dr-door-scene-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 60_000);
}

test('the disabling mutation (renewal-stopped rule off) makes the proof RED', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dr-door-mutation-'));
  try {
    const { seen, expected } = await doorProof(root, true);
    expect(JSON.stringify(seen)).not.toBe(JSON.stringify(expected));
    // the renewing HQ is no longer protected: the door opens and the VM starts
    expect(seen.matrix.renewing).toEqual([0, 1, 1, []]);
    expect(expected.matrix.renewing).toEqual([3, 0, 0, ['hq-down']]);
    // the pinned ping-present shape is still closed by the ping rule — the mutation is caught by the other cases
    expect(seen.pinned.after).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
