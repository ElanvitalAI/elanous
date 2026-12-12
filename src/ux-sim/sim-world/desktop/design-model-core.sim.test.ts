import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const SCENE = 'DESIGN-MODEL-CORE-4';

test('ops/DESIGN-MODEL-CORE-4 retries a failed store write without duplicate frames or orphan links', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'design-model-event-sim-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'ops',
      seed: 1,
      engine: 'graph',
      only: SCENE,
      runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'ops', 'design-model-core-4.json'),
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
      failedWriteRejected: true,
      failedWriteLeftBoardUnchanged: true,
      injectedWriteFailed: true,
      injectedWriteError: 'write-permission',
      injectedFailureLeftBoardUnchanged: true,
      rejectedInputs: [
        'design store requires a non-empty projectRoot',
        'design board not found: missing-board',
      ],
      boardFiles: ['board-sim-flow.json'],
      strayTempFiles: [],
      retryDuplicateFrameIds: [],
      retryDuplicateStepIds: [],
      retryOrphanLinks: [],
      retryStepFrameLinks: [['step-welcome', 'frame-welcome'], ['step-setup', 'frame-setup']],
      retryFrameStepLinks: [['frame-welcome', 'step-welcome'], ['frame-setup', 'step-setup']],
      retryDataEl: 'design.setup.finish',
    });
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
