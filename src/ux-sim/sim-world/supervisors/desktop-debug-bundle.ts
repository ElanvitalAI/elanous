import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildDesktopDebugBundle } from '../../../desktop/debug-bundle.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESKTOP-DEBUG-BUNDLE',
  title: 'Desktop probe, recording and contract diff handoff',
  async run(ctx) {
    const dir = await mkdtemp(join(tmpdir(), 'desktop-debug-scene-'));
    try {
      const recording = join(dir, 'recording.txt');
      await writeFile(recording, `synthetic recording ${ctx.seed}`);
      const input = { probe: { ok: false, summary: 'element missing' }, recording, expected: { element: 'visible' }, actual: { element: 'missing' } };
      const result = await buildDesktopDebugBundle(input);
      const edge = await buildDesktopDebugBundle({ ...input, actual: input.expected });
      const ok = result.status === 'red' && result.redScene?.id === 'DESKTOP-DEBUG-BUNDLE'
        && result.harnessGoalInput?.recording === recording && result.contractDiff.length === 1
        && result.contractDiff[0]?.expected === 'visible' && result.contractDiff[0]?.actual === 'missing'
        && edge.status === 'incomplete' && edge.redScene === null;
      ctx.recorder.event('desktop:debug-bundle', { status: result.status, reason: result.reason, edge: edge.status });
      return ok ? { ok: true } : { ok: false, reason: 'desktop-debug-bundle-mismatch', diff: JSON.stringify({ result, edge }) };
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
}];
