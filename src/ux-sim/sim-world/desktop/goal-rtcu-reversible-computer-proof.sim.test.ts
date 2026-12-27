import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-rtcu-reversible-computer-proof.js';

test('GOAL-RTCU-REVERSIBLE-COMPUTER-PROOF: VM-first risky work, rollback card, confirm-gated real PC, needs-human instead of real-PC fallback', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'sim-reversible-'));
  try {
    for (const scenario of simWorldScenarios) {
      const res = await scenario.run({
        world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot, random: () => 0,
        device: () => { throw new Error('no device'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
      });
      expect(res).toEqual({ ok: true });
    }
    expect(events).toEqual([
      'rtcu.reversible.ok-and-fail', 'rtcu.reversible.apply-gate', 'rtcu.reversible.vm-down-or-void', 'rtcu.reversible.stop-rules',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
