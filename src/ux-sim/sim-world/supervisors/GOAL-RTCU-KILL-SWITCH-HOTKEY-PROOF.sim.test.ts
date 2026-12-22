import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { simWorldScenarios } from './GOAL-RTCU-KILL-SWITCH-HOTKEY-PROOF.js';
import { tmpdir } from 'node:os';
import { createSimWorldRecorder } from '../recorder.js';

test.each([1, 2])('native hotkey stops all active hands within one second (seed %i)', async seed => {
  const scene = simWorldScenarios[0]!;
  const events: unknown[] = [];
  expect(readFileSync(new URL('../../worlds/packs/supervisors/rtcu-kill-switch-hotkey.yaml', import.meta.url), 'utf8')).toContain(scene.id);
  const recorder = createSimWorldRecorder({ dir: tmpdir(), world: 'supervisors', scenario: scene.id, engine: 'legacy', seed });
  const result = await scene.run({ seed, scenarioId: scene.id, world: 'supervisors', engine: 'legacy',
    universeRoot: tmpdir(), random: () => seed / 3, device: () => { throw new Error('No devices in this scene'); },
    recorder: { ...recorder, event: (_name, data) => { events.push(data); } },
  });
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([expect.objectContaining({ hands: 3, held: 0, elapsedMs: expect.any(Number) })]);
});
