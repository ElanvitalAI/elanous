// LAND-REPAIR-62579-1 — the merged room-disk scene preserves rest remaining
import { join } from 'node:path';
import { simWorldScenarios as restRemainingScenes } from './room-reads-the-work-disk-rest-remaining.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-62579-ROOM-DISK-REST',
    title: "the merged room-disk scene preserves rest remaining",
    async run(ctx) {
      const observed: Array<{ kind: string; data: unknown }> = [];
      const result = await restRemainingScenes[0]!.run({
        ...ctx,
        scenarioId: restRemainingScenes[0]!.id,
        universeRoot: join(ctx.universeRoot, 'room-disk-rest'),
        recorder: { ...ctx.recorder, event: (kind, data) => { observed.push({ kind, data }); } },
      });
      const events = observed.map(({ kind, data }) => [kind, data] as const);
      const expected = [
        ['work-and-root', { workMb: 187392, rootMb: 10240, rootCleaned: true }],
        ['split-disk-placement', { measured: 187392, capacity: 42 }],
        ['root-safeguard', { freeGb: 51, workFreeMb: 187392, room: { cap: 10, left: 10, slots: 5 } }],
        ['split-disk-placement', { measured: 187392, capacity: 42 }],
      ] as const;
      ctx.recorder.event('land-62579-room-disk-rest', { result, events });
      if (!result.ok) return result;
      if (JSON.stringify(events) !== JSON.stringify(expected)) {
        return { ok: false, reason: 'room-disk observations changed', diff: JSON.stringify({ events, expected }) };
      }
      return { ok: true };
    },
  },
];
