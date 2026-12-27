import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './subagent-scale-out.js';
import { createSimWorldRecorder } from '../recorder.js';

test('fleet done-when scene records saturation, a consumer restart and all results', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'fleet-scale-out-'));
  const events = new Map<string, unknown>();
  try {
    const scene = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({
      dir: universeRoot, world: 'fleet', scenario: scene.id, engine: 'legacy', seed: 1,
    });
    const result = await scene.run({
      world: 'fleet', scenarioId: scene.id, seed: 1, engine: 'legacy', universeRoot,
      random: () => 0,
      recorder: { ...recorder, event: (name, data) => { events.set(name, data); } },
      device: () => { throw new Error('No UI device needed'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    });
    expect(result).toEqual({ ok: true });
    expect(events.get('consumer-restart')).toMatchObject({ restored: true, kpi: { concurrent: 13, outputsPerHour: 1 } });
    expect(events.get('worker-restart')).toMatchObject({ state: 'interrupted' });
    expect(events.get('delivery-kpi')).toMatchObject({ kpi: { peakConcurrent: 14, outputsPerHour: 14, concurrent: 0 } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
