import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './cleanup-vm-burst.js';

test('CLEANUP-VM-BURST-STANDBY sim-world scene passes across seeds 1-5 on legacy and graph engines', async () => {
  expect(simWorldScenarios.map(s => s.id)).toEqual(['CLEANUP-VM-BURST-STANDBY']);
  const root = mkdtempSync(join(tmpdir(), 'sim-cleanup-burst-'));
  try {
    const events: { kind: string; data: unknown }[] = [];
    for (const engine of ['legacy', 'graph'] as const) {
      for (const seed of [1, 2, 3, 4, 5]) {
        const ctx = {
          world: 'supervisors',
          scenarioId: 'CLEANUP-VM-BURST-STANDBY',
          seed,
          engine,
          universeRoot: root,
          recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) },
          random: () => 0.5,
          device: () => {
            throw new Error('no device');
          },
        } as unknown as SimWorldScenarioContext;
        expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
      }
    }
    expect(events.filter(e => e.kind === 'cleanup-vm-burst:pass')).toHaveLength(10);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
