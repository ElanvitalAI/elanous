import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './rtcu-scenario-reaction-bench-weekly.js';

test('one weekly reaction benchmark table from the registered CLI', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reaction-weekly-ops-'));
  const events: unknown[] = [];
  try {
    const scene = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({ dir: root, world: 'ops', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({
      universeRoot: root, scenarioId: scene.id, seed: 1,
      world: 'ops', engine: 'legacy', random: () => 0.5,
      device: () => { throw new Error('This scene uses no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { ...recorder, event: (name, data) => { recorder.event(name, data); events.push(data); } },
    })).toEqual({ ok: true });
    expect(events).toEqual([{ tables: 1, samples: 2 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
