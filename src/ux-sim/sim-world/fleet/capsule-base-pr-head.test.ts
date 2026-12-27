import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './capsule-base-pr-head.js';

test('a stopped repair starts at the PR head and recovers the exact merge', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'capsule-repair-'));
  try {
    const events: string[] = [];
    const scenario = simWorldScenarios[0]!;
    const run = { world: 'fleet', engine: 'graph', seed: 1 } as const;
    const ctx: SimWorldScenarioContext = {
      ...run,
      scenarioId: scenario.id,
      universeRoot,
      random: () => 0,
      device: () => { throw new Error('This scene has no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: {
        ...createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scenario.id }),
        event: (_channel, data) => { events.push(String(data?.event)); },
      },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual(['capsule-started', 'merge-created', 'capsule-stopped', 'merge-restored']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000); // Match the process budget used by other Git-backed SimKit tests.
