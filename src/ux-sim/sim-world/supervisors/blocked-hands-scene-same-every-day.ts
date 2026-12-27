import { join } from 'node:path';
import { simWorldScenarios as original } from './blocked-hands-reads-open-blocks.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Keep the observation and its block rows fixed while moving the machine clock, not the event clock.
const EVENT_TIME = Date.parse('2026-12-22T23:13:00.000Z');
const DAY = 24 * 60 * 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BLOCKED-HANDS-SCENE-SAME-EVERY-DAY',
  title: 'The same blocked-hand observation on two machine-clock days',
  async run(ctx) {
    const realNow = Date.now;
    try {
      for (const offset of [0, 10] as const) {
        Date.now = () => EVENT_TIME + offset * DAY;
        const events: Array<{ kind: string; data: unknown }> = [];
        const recorder = { ...ctx.recorder, event: (kind: string, data: unknown) => {
          events.push({ kind, data });
          ctx.recorder.event(kind, { machineDayOffset: offset, ...data as object });
        } };
        const result = await original[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, `day-${offset}`), recorder });
        if (!result.ok) return simWorldFailure(`machine day +${offset}: ${result.diff}`, result.reason);
        const tallies = events.filter(e => e.kind === 'stuck-tally').map(e => (e.data as { tally: { count: number } }).tally.count);
        if (tallies.join(',') !== '0,8') return simWorldFailure(`machine day +${offset}: expected tallies 0,8, got ${tallies.join(',')}`);
      }
      return { ok: true };
    } finally { Date.now = realNow; }
  },
}];
