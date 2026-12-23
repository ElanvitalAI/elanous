import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-48952-PROOF',
  title: 'Strip operational train paths before P0 review autofire and preserve queue bytes',
  async run(ctx) {
    const root = ctx.universeRoot;
    const queue = join(root, 'operational.queue');
    const original = Buffer.from('48201|p0 keep this row\r\n\n');
    writeFileSync(queue, original);
    const previous = process.env.LAND_TRAIN_QUEUE;
    // A judge rooted under the mission home misses the first green review tick.
    const scratch = mkdtempSync('/tmp/autofire-');
    try {
      process.env.LAND_TRAIN_QUEUE = queue;
      // The supervisor already runs in the OS sandbox. macOS refuses nested sandbox-exec.
      const result = await runSimWorlds({
        worldId: 'judge', only: 'P0-REVIEW-AUTOFIRE', seed: ctx.seed, engine: ctx.engine,
        stateRoot: scratch, runId: 'autofire', isolate: 'inline', expectBaseFile: null,
        env: { LAND_TRAIN_QUEUE_LOCK: queue, LAND_TRAIN_FUTURE_PATH: queue },
      });
      const unchanged = readFileSync(queue).equals(original);
      const [row] = result.scenarios;
      ctx.recorder.event('kernel.autofire', { unchanged, verdict: row?.verdict });
      if (!unchanged) return { ok: false, diff: 'P0 review autofire changed the operational queue bytes' };
      if (!result.ok || result.scenarios.length !== 1 || row?.scenario !== 'P0-REVIEW-AUTOFIRE' || row.engine !== ctx.engine || row.verdict !== 'pass')
        return { ok: false, diff: row?.diffFirstLine ?? 'Expected one passing P0-REVIEW-AUTOFIRE run' };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.LAND_TRAIN_QUEUE;
      else process.env.LAND_TRAIN_QUEUE = previous;
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
