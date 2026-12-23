import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-FANOUT-VM-SPOT-HANDS-PROOF.js';

test('spot Windows recipe uses the real runner, serializes work and recovers after eviction', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-spot-proof-'));
  const events: unknown[] = [];
  try {
    const scene = simWorldScenarios[0]!;
    const result = await scene.run({ universeRoot, world: 'supervisors', scenarioId: scene.id,
      seed: 1, engine: 'graph', recorder: { event: (...args: unknown[]) => events.push(args) },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([['rtcu.spot-recipe', { recipe: 'first-run-no-wsl', passed: true,
      overlap: 'refused', eviction: 'failed', recovery: 'passed' }]]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
