import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fleet-capsule-pty-live-brain.js';

test('capsule PTY carries the live brain while simulation stays fake', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'capsule-live-brain-'));
  try {
    const events: Array<{ channel: string; data: unknown }> = [];
    const scenario = simWorldScenarios[0]!;
    const run = { world: 'fleet', engine: 'graph', seed: 1 } as const;
    const ctx: SimWorldScenarioContext = {
      ...run, scenarioId: scenario.id, universeRoot, random: () => 0,
      device: () => { throw new Error('This scene has no devices'); },
      recorder: {
        ...createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scenario.id }),
        event: (channel, data) => { events.push({ channel, data }); },
      },
      readProduct: () => { throw new Error('Unexpected product read'); },
    };
    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([{ channel: 'capsule.pty.brain', data: { carried: true, modes: ['default', 'fake', 'fake'] } }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
