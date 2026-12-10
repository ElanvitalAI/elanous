import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const SCENE = 'DESIGN-MODEL-CORE-EVENT';

test('desktop/DESIGN-MODEL-CORE-EVENT persists board via synthetic flow event and reloads in fresh store', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'design-model-event-sim-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop',
      seed: 1,
      engine: 'graph',
      only: SCENE,
      runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'desktop', 'design-model-core-event.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: SCENE })]);

    const events = readFileSync(join(runDir, SCENE, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; data: Record<string, unknown> });
    const recorded = events.find((e) => e.kind === 'desktop.design-model-event');
    expect(recorded?.data).toEqual({
      createdOk: true,
      reopenedMatches: true,
      stepIds: ['step-welcome', 'step-setup'],
      frameIds: ['frame-welcome', 'frame-setup'],
      listedCount: 1,
      listedUpdatedAt: '2026-12-09T01:10:00.000Z',
      isolatedOtherProjectNull: true,
      invalidEventRejected: true,
      corruptRejected: true,
    });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
