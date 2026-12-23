// COUNCIL-COUNTS-WHAT-REACHED-MAIN: on 12-22 main took 1009 PRs and every hourly council read «landed 0/h».
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-COUNTS-WHAT-REACHED-MAIN',
  title: 'Landings by any door count, and a main that cannot be read is unmeasured, not zero',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-22T19:00:00Z'), at = (min: number) => new Date(now - min * 60_000).toISOString();
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    // the train took 40 cars and landed none itself; 30 of them and 5 others reached main by another door
    writeFileSync(join(root, 'land-graph/train.jsonl'), [{ at: at(24 * 60), event: 'train.compose' },
      { at: at(30), event: 'train.take', prs: Array.from({ length: 40 }, (_, i) => i + 1) }].map(r => JSON.stringify(r)).join('\n') + '\n');
    const main = [...Array.from({ length: 30 }, (_, i) => i + 1), 101, 102, 103, 104, 105].map(pr => `${String(pr).padStart(40, '0')}\tFix (#${pr})`).join('\n');
    const read = (log: string | null) => {
      const t = stageCapacityTick(root, now, 50, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 1, landsPerHour: 0, trainQueue: 9, output: { pulls: () => [], git: () => log } });
      return { land: t.stages.find(s => s.id === 'land')?.value, success: t.rates.train_success.value, source: t.rates.train_success.source };
    };
    const seen = { readable: read(main), unreadable: read(null) };
    recorder.event('council.lands', seen);
    const want = { readable: { land: 35, success: 0.75, source: 'measured' }, unreadable: { land: null, success: seen.unreadable.success, source: 'default' } };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ seen, want }) };
  },
}];
