import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-ff80e299e95fedb61554-10.js';

test('ops/FU-RECOVERY-FF80E299E95FEDB61554-10 a 21h zero-pass canary hold is bounded, opened and escalated', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-FF80E299E95FEDB61554-10']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fu-recovery-ff80-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'ops', scenarioId: 'FU-RECOVERY-FF80E299E95FEDB61554-10', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
