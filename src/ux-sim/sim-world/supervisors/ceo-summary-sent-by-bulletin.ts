// Partial evidence: failed bulletin probes must remain explicitly unmeasured.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bulletinWrite } from '../../../loops/bulletin-write.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CEO-SUMMARY-SENT-BY-BULLETIN',
  title: 'Bulletin records failed measurements explicitly',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'seat', 'OPS', 'BULLETIN-NOW.md');
    await bulletinWrite({ input: { window: '2026-12-23T07:08:00Z', stage: 'shadow', vars: { stateRoot: ctx.universeRoot, seatState: join(ctx.universeRoot, 'seat') } } }, {
      now: () => new Date('2026-12-23T07:08:00Z'),
      facts: async () => ({ phase: null, landedTotal: null, idleSeats: null, handsUp: null }),
      kpiHead: () => 'KPI unmeasured', recipients: () => [],
    });
    const text = readFileSync(file, 'utf8');
    if (!text.includes('- 착지: (못 잼 · main 커밋 수)')) return { ok: false, reason: 'unmeasured main count', diff: 'Expected explicit 못 잼 for failed main count' };
    if (text.includes('main 총 0')) return { ok: false, reason: 'false zero', diff: 'Failed main count became zero' };
    await bulletinWrite({ input: { window: '2026-12-23T08:08:00Z', stage: 'shadow', vars: { stateRoot: ctx.universeRoot, seatState: join(ctx.universeRoot, 'seat') } } }, {
      now: () => new Date('2026-12-23T08:08:00Z'),
      facts: async () => ({ phase: '', landedTotal: Infinity, idleSeats: [], handsUp: -1 }),
      kpiHead: () => 'KPI unmeasured', recipients: () => [],
    });
    const invalid = readFileSync(file, 'utf8');
    if (!invalid.includes('- 착지: (못 잼 · main 커밋 수)') || !invalid.includes('- ✋ OP 미읽음: (못 잼 · 우편 원장)') || !invalid.includes('- 국면: (못 잼 · op-pulse 상태)'))
      return { ok: false, reason: 'invalid facts', diff: 'Invalid numeric and empty facts must remain unmeasured' };
    return { ok: true };
  },
}];
