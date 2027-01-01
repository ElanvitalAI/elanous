// CAPTAIN-SPREADS-GRIDS-2 — local capacity wins, spot is the next fallback, and a pinned writer group stays whole.
import assert from 'node:assert/strict';
import { selectCapacityForWriterGroup } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAPTAIN-PREFERS-NEAREST-CAPACITY',
    title: 'Capacity selection respects local spot fixed precedence and writer pins',
    async run(ctx) {
      // source: 내부 문서 `CONDUCTOR` — literal capacity matrix for this proof.
      const candidates = [
        { host: 'fixed-grid', market: 'fixed' as const, availableSlots: 8 },
        { host: 'spot-grid', market: 'spot' as const, availableSlots: 3 },
        { host: 'local-grid', market: 'local' as const, availableSlots: 2 },
        { host: 'pinned-local', market: 'local' as const, availableSlots: 2, pinnedWriterGroup: 'writer-a' },
        { host: 'pinned-spot', market: 'spot' as const, availableSlots: 1 },
      ];
      const pinned = selectCapacityForWriterGroup(candidates, 'writer-a', 2);
      const local = selectCapacityForWriterGroup(candidates, 'writer-b', 2);
      const spot = selectCapacityForWriterGroup(candidates, 'writer-b', 3);
      const fixed = selectCapacityForWriterGroup(candidates, 'writer-b', 5);
      const oversizedPinned = selectCapacityForWriterGroup(candidates, 'writer-a', 3);
      const writes = (['part-a', 'part-b'] as const).map(part => ({
        part,
        file: 'shared-output',
        host: selectCapacityForWriterGroup(candidates, 'writer-a', 1)?.host,
      }));
      assert.deepEqual([pinned, local, spot, fixed], [
        { host: 'pinned-local', market: 'local', availableSlots: 2, pinnedWriterGroup: 'writer-a' },
        { host: 'local-grid', market: 'local', availableSlots: 2 },
        { host: 'spot-grid', market: 'spot', availableSlots: 3 },
        { host: 'fixed-grid', market: 'fixed', availableSlots: 8 },
      ]);
      assert.equal(pinned?.host, 'pinned-local');
      assert.deepEqual([local?.market, spot?.market, fixed?.market], ['local', 'spot', 'fixed']);
      assert.deepEqual([local?.market, spot?.market, fixed?.market, oversizedPinned], ['local', 'spot', 'fixed', null]);
      assert.deepEqual(writes, [
        { part: 'part-a', file: 'shared-output', host: 'pinned-local' },
        { part: 'part-b', file: 'shared-output', host: 'pinned-local' },
      ]);
      assert.deepEqual([simWorldScenarios[0]?.id, local?.market, spot?.market, fixed?.market, oversizedPinned], ['CAPTAIN-PREFERS-NEAREST-CAPACITY', 'local', 'spot', 'fixed', null]);
      ctx.recorder.event('capacity-selection', { pinned: pinned?.host, local: local?.host, spot: spot?.host, fixed: fixed?.host });
      return { ok: true };
    },
  },
];
