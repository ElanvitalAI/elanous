import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';
import { replaySlotWait } from './fleet-batch-slot-wait-remeasure.js';

const fixture = (parse(readFileSync(new URL('../../worlds/packs/fleet/fleet-batch-test-hot-split.yaml', import.meta.url), 'utf8')) as {
  fixture: { original: string; suites: Record<string, string>; replay: { goals: number; peak: number } };
}).fixture;
const repo = new URL('../../../../', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-BATCH-TEST-3A63D0',
  title: 'Fleet batch test responsibilities have separate owners and preserve slot-wait outcomes',
  async run(ctx) {
    const original = readFileSync(new URL(fixture.original, repo), 'utf8');
    const misplaced = Object.entries(fixture.suites).filter(([path, marker]) => {
      const suite = new URL(path, repo);
      return original.includes(marker) || !existsSync(suite) || !readFileSync(suite, 'utf8').includes(marker);
    }).map(([path]) => path);
    if (misplaced.length) return { ok: false, reason: 'Fleet batch test responsibilities are still combined', diff: misplaced.join(', ') };

    const { goals, peak } = fixture.replay;
    const policy = loadFleetBatchPolicy();
    const { slotWait: _slotWait, ...oneShot } = policy;
    const completed = await replaySlotWait(policy);
    const refused = await replaySlotWait(oneShot);
    ctx.recorder.event('fleet.batch.test-split', { completed, refused, suites: Object.keys(fixture.suites) });
    const ok = completed.spawned === goals && completed.peak === peak && completed.states.every(state => state === 'done')
      && refused.spawned === 0 && refused.refusals.length === goals && refused.refusals.every(reason => reason === 'no-slot');
    return ok ? { ok: true } : { ok: false, reason: 'Fleet batch replay outcomes changed', diff: JSON.stringify({ completed, refused }) };
  },
}];
