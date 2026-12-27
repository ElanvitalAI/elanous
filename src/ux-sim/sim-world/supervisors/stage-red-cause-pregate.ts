// A partial repair: an interrupted placement must not be reported as a server refusal.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCeoTick } from '../../../kit/op-mandate/live.js';
import { gatherCauses } from '../../../kit/stage-capacity/causes.js';
import { loadStageCapacity, stageCapacityTick, tailSince } from '../../../kit/stage-capacity/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-RED-CAUSE-PREGATE',
  title: 'Incomplete placement evidence is not a no-server refusal',
  async run({ universeRoot: root, recorder }) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const at = new Date(now - 60_000).toISOString();
    const dir = join(root, 'gate-desk', 'jobs'); mkdirSync(dir, { recursive: true });
    const keys = Array.from({ length: 80 }, (_, i) => `check-${i}`);
    for (const key of keys) writeFileSync(join(dir, `${key}.json`), JSON.stringify({ status: 'queued' }));
    const skipped = Object.fromEntries([...Array.from({ length: 19 }, (_, i) => [`room-${i}`, 'room-0']), ...Array.from({ length: 3 }, (_, i) => [`over-${i}`, 'overloaded']), ...Array.from({ length: 2 }, (_, i) => [`not-${i}`, 'not-ready'])]);
    const rows = keys.slice(0, 59).map(key => ({ at, ev: 'placement', key, chosen: null, skipped }));
    // A prior refusal followed by a cut/incomplete decision must not leave a false refusal.
    const events = [...rows, { at, ev: 'placement', key: keys[59], chosen: null, skipped }, { at, ev: 'placement', key: keys[59], skipped }];
    writeFileSync(join(root, 'gate-desk', 'events.jsonl'), events.map(x => JSON.stringify(x)).join('\n') + '\n');
    const counts = gatherCauses(root, now, loadStageCapacity(), { pregate: keys, pregateWhole: true, landed: [], tailSince }).pregate?.counts;
    recorder.event('pregate.causes', { counts });
    const want = [{ id: 'no-server', n: 59, detail: 'room-0 19 · overloaded 3 · not-ready 2' }, { id: 'check-queued', n: 21 }];
    const causeNamed = JSON.stringify(counts) === JSON.stringify(want);
    const saved = process.env.ELANOUS_PHASE_OFF;
    process.env.ELANOUS_PHASE_OFF = '1';
    const listed: string[][] = [];
    try {
      for (const key of keys) writeFileSync(join(dir, `${key}.json`), JSON.stringify({ key, status: 'queued', kind: 'cheap-check', queuedAt: at, submittedAt: at, by: 'scene', params: {}, attempt: 1 }));
      for (let n = 1; n <= 2; n++) {
        stageCapacityTick(root, now + (n - 1) * 15 * 60_000, 50, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 40, trainQueue: 0 });
        const row = await runCeoTick({
          root, nowMs: now + n * 15 * 60_000, version: '0.4.28', door: () => ({ rc: 0, out: '' }),
          ports: { fedKpi: () => null, loadPerCpu: () => 0.2, hqCauses: () => [], hqTop: () => [] },
        });
        listed.push(row.deviations.filter(d => d.symptom === 'stage-red').map(d => d.key).filter(k => k.includes('pregate')));
      }
    } finally {
      if (saved === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = saved;
      rmSync(join(root, 'stage-capacity'), { recursive: true, force: true });
      rmSync(join(root, 'elan'), { recursive: true, force: true });
    }
    recorder.event('pregate.ceo-ticks', { pregate: listed });
    const ticksClear = JSON.stringify(listed) === JSON.stringify([[], []]);
    return causeNamed && ticksClear ? { ok: true } : { ok: false, diff: `placement counts: ${JSON.stringify(counts)} ticks ${JSON.stringify(listed)}` };
  },
}];
