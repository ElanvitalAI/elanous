import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './fu-main-e7c2280f9cf7b878e34b.js';
import { createSimWorldRecorder } from '../recorder.js';

test('synthetic success leaves the original recovery ticket unverified', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-evidence-'));
  try {
    const events: Array<{ name: string; data: any }> = [];
    const scenario = simWorldScenarios[0]!;
    const result = await scenario.run({
      world: 'ops', scenarioId: scenario.id, seed: 1, engine: 'legacy', universeRoot: root,
      recorder: { ...createSimWorldRecorder({ dir: join(root, 'rec'), world: 'ops', scenario: scenario.id, seed: 1, engine: 'legacy' }),
        event: (name, data) => events.push({ name, data }) },
      random: () => 0.5, device: () => { throw new Error('no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(events.find(e => e.name === 're-placed')?.data.again).toBe('C0BD71D9E5DC66A9F1A6-0');
    expect(events.find(e => e.name === 'original-ticket-evidence')?.data).toMatchObject({
      ticket: '4AF7B08528A3297D2DB0-110', status: 'unknown',
    });
    expect(result).toEqual({ ok: false, diff: 'original ticket reproduction and re-placement are unverified', reason: 'original ticket evidence missing' });
    const table = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/ops/fu-main-e7c2280f9cf7b878e34b.json'), 'utf8'));
    expect(table.entries[`ops/${scenario.id}`]).toMatchObject({ expect: 'red', redReason: 'original ticket evidence missing' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
