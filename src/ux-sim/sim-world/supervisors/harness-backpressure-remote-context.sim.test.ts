import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './harness-backpressure-remote-context.js';
import type { SimWorldScenarioContext } from '../types.js';

test('backpressure remote-context proof measures locally and preserves unknown on failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'backpressure-sim-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const ctx = { universeRoot, engine: 'legacy', recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const poolEvents = events.filter(e => e.name === 'pool-msb1.backpressure');
    expect(poolEvents).toHaveLength(2);
    expect(poolEvents[0]?.data).toMatchObject({ unreachable: false, localPods: true, remoteKubectl: [], signals: { podRecommended: 2 }, launchBudget: 2 });
    expect(poolEvents[1]?.data).toMatchObject({ unreachable: true, remoteKubectl: [], signals: { podRecommended: 'unknown' } });
    expect(poolEvents[1]?.data.reasons).toContain('unknown:podRecommended.remote');
    const sealedEvents = events.filter(e => e.name.startsWith('sealed-backpressure.'));
    expect(sealedEvents.map(e => [e.name, e.data.observed])).toEqual([
      ['sealed-backpressure.C1.1', { recommended: 2, unavailable: 0 }],
      ['sealed-backpressure.E1.1', { recommended: 'unknown', unavailable: 1 }],
      ['sealed-backpressure.U1.1', { recommended: 2, unavailable: 0 }],
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
