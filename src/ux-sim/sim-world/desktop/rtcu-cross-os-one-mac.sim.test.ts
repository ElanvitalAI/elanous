import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-cross-os-one-mac.js';

test('RTCU-CROSS-OS-ONE-MAC runs the full cross-OS proof under the cell scene ID', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['RTCU-CROSS-OS-ONE-MAC']);
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-cross-os-cell-'));
  try {
    const scenario = simWorldScenarios[0]!;
    expect(await scenario.run({
      world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot,
      random: () => 0, device: () => { throw new Error('no device'); }, recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual([
      'rtcu.cross-os.ok', 'rtcu.cross-os.partial-failure', 'rtcu.cross-os.vm-unreachable',
      'rtcu.cross-os.restore-invalidated', 'rtcu.cross-os.no-experiment-host',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
