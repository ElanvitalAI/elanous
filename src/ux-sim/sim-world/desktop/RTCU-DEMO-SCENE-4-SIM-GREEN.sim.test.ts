import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './RTCU-DEMO-SCENE-4-SIM-GREEN.js';

for (const seed of [1, 2]) test(`RTCU demo scene 4: real entry points, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-demo-scene4-'));
  const events: string[] = [];
  try {
    expect(simWorldScenarios.map(scene => scene.id)).toEqual(['RTCU-DEMO-SCENE-4-SIM-GREEN']);
    const scenario = simWorldScenarios[0]!;
    const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scenario.id, engine: 'legacy', seed });
    expect(await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed,
      universeRoot, random: () => 0, device: () => { throw Error('No device expected'); },
      recorder: { ...recorder, event(name, data) { events.push(name); recorder.event(name, data); } },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
    expect(events.filter(name => name === 'rtcu.chat-voice-screen.voice')).toHaveLength(1);
    expect(events.filter(name => name === 'desktop.expect.plan')).toHaveLength(6);
    expect(events.filter(name => name === 'rtcu.demo.scene4.host')).toHaveLength(4);
    expect(events.at(-1)).toBe('rtcu.demo.scene4.consent');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
