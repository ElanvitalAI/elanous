import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rail-gcp1-rc-nonzero.js';

test('failed regular rail names update-all and the next regular rail returns a done rc=0 receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-gcp1-rc-nonzero-'));
  const events: Array<{ name: string; value: unknown }> = [];
  try {
    const ctx = { world: 'ops', scenarioId: 'RAIL-GCP1-RC-NONZERO', seed: 1,
      engine: 'graph', universeRoot: root, recorder: { event: (name: string, value: unknown) => events.push({ name, value }) },
      random: () => 0.5, device: () => { throw new Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ name: 'rail.regular.receipt', value: {
      first: 'update-all(fail rc=1)', next: 'done rc=0', synthetic: true,
    } }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
