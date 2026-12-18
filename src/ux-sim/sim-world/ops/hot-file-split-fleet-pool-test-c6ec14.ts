import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env, host } from '../../../worker/fleet-pool-fixtures.js';
import { createFleetPool } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-POOL-TEST-C6EC14',
  title: 'Fleet pool test split preserves placement and scheduler behavior',
  async run({ universeRoot, recorder }) {
    const source = (name: string) => readFileSync(join(import.meta.dir, '../../../worker', name), 'utf8');
    const placement = source('fleet-pool.test.ts');
    const scheduler = source('fleet-pool-scheduler.test.ts');
    const lines = placement.split('\n').length - 1;
    recorder.event('fleet.split', { lines, schedulerLines: scheduler.split('\n').length - 1 });
    if (lines >= 307 || !placement.includes("describe('placement'") ||
        placement.includes('createFleetPool') || !scheduler.includes("describe('lease fencing before scheduler tick'")) {
      return { ok: false, diff: 'Expected separate placement and lease suites and fewer than 307 original lines' };
    }

    // A larger production host must never take work queued in this isolated universe.
    let held = true;
    const starts: string[] = [];
    const summaries: string[] = [];
    const pool = createFleetPool({
      captain: 'sim', deliver: note => summaries.push(note.summary),
      ports: {
        now: () => 0,
        account: () => ({ concurrency: null, factor: 1 }),
        bodies: () => [
          host('prod', 'in-process', 32000),
          host('local', 'in-process', 9000, { universe: universeRoot, newWorkHold: held ? 'maintenance' : undefined }),
        ],
        store: key => join(universeRoot, key),
        run: async (_, body) => {
          starts.push(body.id);
          return { ok: true, output: 'completed' };
        },
      },
    });
    pool.launch(env({ universe: universeRoot, payer: null }));
    const queued = pool.snapshot().queued;
    if (queued !== 1 || starts.length !== 0) return { ok: false, diff: 'Held task should remain queued' };
    held = false;
    pool.tick();
    await Promise.resolve();
    const delivered = pool.snapshot().delivered;
    recorder.event('fleet.release', { queued, starts, summaries, delivered });
    return starts.join(',') === 'local/in-process' && summaries.join(',') === 'completed' && delivered === 1
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ starts, summaries, delivered }) };
  },
}];
