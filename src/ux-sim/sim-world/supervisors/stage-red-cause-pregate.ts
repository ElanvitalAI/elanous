// A partial repair: an interrupted placement must not be reported as a server refusal.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatherCauses } from '../../../kit/stage-capacity/causes.js';
import { loadStageCapacity, tailSince } from '../../../kit/stage-capacity/live.js';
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
    return JSON.stringify(counts) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `placement counts: ${JSON.stringify(counts)}` };
  },
}];
