import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fedKpi } from '../../../fed-state/kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-READ-ONCE-OLD-ROW', title: 'Old hand state remains visible',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'old-hand.jsonl');
    writeFileSync(path, JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', type: 'hand', seat: 'HAND-1', state: 'idle', workReady: true }) + '\n');
    const result = fedKpi({ path, now: new Date('2026-03-01T00:00:00.000Z'), window: '1h', gitLands: false });
    ctx.recorder.event('old-hand', { seats: result.idleWithWorkSeats });
    return JSON.stringify(result.idleWithWorkSeats) === '["HAND-1"]' ? { ok: true } : { ok: false, diff: `old hand missing: ${JSON.stringify(result.idleWithWorkSeats)}` };
  },
}];
