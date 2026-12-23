import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as dispatch from '../../../loop-agent/v3/scale-dispatch.js';
import * as core from '../../../loop-agent/v3/scale-dispatch-core.js';
import * as work from '../../../loop-agent/v3/scale-dispatch-work.js';
import * as capsules from '../../../loop-agent/v3/scale-dispatch-capsules.js';
import * as health from '../../../loop-agent/v3/scale-dispatch-health.js';
import { runSimWorlds } from '../kernel.js';

test('split facade preserves runtime identity of every public split export', () => {
  for (const module of [core, work, capsules, health]) {
    for (const [name, value] of Object.entries(module)) {
      expect((dispatch as Record<string, unknown>)[name], `facade ${name}`).toBe(value);
    }
  }
});

test('split dispatch scene and capsule and health paths run in isolation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clear-fu-46324-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 42, engine: 'legacy', only: 'HOT-FILE-SPLIT-SCALE-DISPATCH-3147D3', stateRoot: root, runId: 'clear-fu-46324', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass']);
    expect(result.ok).toBe(true);
    expect(dispatch.breakerProbeFor({ successRatio: 0, window: 2, failStreak: 2 }, 2, 0.5)).toBe(1);
    let called = 0;
    const runner = { async run() { called++; return { ok: true, exitCode: 0, summary: 'done' }; } };
    const wrapped = dispatch.withReviewSlots(runner, { acquire: () => { throw new Error('unexpected slot'); }, release: () => {} } as never);
    const outcome = await wrapped.run({ lease: { item: { kind: 'e4-run' } } } as never);
    expect(outcome.ok).toBe(true);
    expect(called).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
