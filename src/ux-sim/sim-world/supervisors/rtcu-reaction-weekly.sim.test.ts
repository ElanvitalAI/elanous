import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-RTCU-SCENARIO-REACTION-BENCH-WEEKLY-PROOF.js';

test('weekly reaction bench through the registered CLI and real store', async () => {
  const root = mkdtempSync(join(tmpdir(), 'reaction-weekly-'));
  const events: unknown[] = [];
  try {
    const scene = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: scene.id, engine: 'legacy', seed: 1 });
    expect(await scene.run({ universeRoot: root, scenarioId: scene.id, seed: 1,
      world: 'supervisors', engine: 'legacy', random: () => 0.5,
      device: () => { throw new Error('This scene uses no devices'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { ...recorder, event: (name, data) => { recorder.event(name, data); events.push(data); } },
    })).toEqual({ ok: true });
    expect(events).toEqual([{ samples: 2, undated: 1 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
