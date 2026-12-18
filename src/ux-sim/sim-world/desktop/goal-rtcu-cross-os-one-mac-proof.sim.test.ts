import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-rtcu-cross-os-one-mac-proof.js';

test('GOAL-RTCU-CROSS-OS-ONE-MAC-PROOF: cross-OS VM + Mac hand via E-ARTIFACT-REF, partial failure, VM unreachable, restore invalidation and tag gate', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cross-os-'));
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({
        world: 'desktop',
        scenarioId: scenario.id,
        engine: 'legacy',
        seed: 1,
        universeRoot,
        random: () => 0,
        device: () => { throw new Error('no device'); },
        recorder,
      });
      expect(res).toEqual({ ok: true });
    }
    expect(events).toEqual([
      'rtcu.cross-os.ok',
      'rtcu.cross-os.partial-failure',
      'rtcu.cross-os.vm-unreachable',
      'rtcu.cross-os.restore-invalidated',
      'rtcu.cross-os.no-experiment-host',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
