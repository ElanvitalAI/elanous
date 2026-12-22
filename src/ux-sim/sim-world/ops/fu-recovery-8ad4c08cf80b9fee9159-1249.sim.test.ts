import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-recovery-8ad4c08cf80b9fee9159-1249.js';

test('ops/FU-RECOVERY-8AD4C08CF80B9FEE9159-1249 only a real PTY failure reaches RECOVERY', async () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['FU-RECOVERY-8AD4C08CF80B9FEE9159-1249']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-tab-close-'));
  const events: { kind: string; data: unknown }[] = [];
  try {
    const ctx = { world: 'ops', scenarioId: 'FU-RECOVERY-8AD4C08CF80B9FEE9159-1249', seed: 3, engine: 'graph', universeRoot,
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } }, random: () => 0.5,
      device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result, JSON.stringify(events)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
