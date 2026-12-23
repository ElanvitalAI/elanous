import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-PR49744-HOST-LOCK-PER-CANDIDATE-PROOF.js';

for (const scene of simWorldScenarios) test(scene.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'candidate-lock-proof-'));
  const events: unknown[] = [];
  try {
    expect(await scene.run({ universeRoot, world: 'supervisors', scenarioId: scene.id,
      seed: 1, engine: 'graph', recorder: { event: (...args: unknown[]) => events.push(args) },
    } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
