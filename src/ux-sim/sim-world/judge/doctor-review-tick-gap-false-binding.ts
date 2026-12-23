import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { situationDir } from '../../../kit/liaison/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-REVIEW-TICK-GAP-FALSE-BINDING',
  title: 'Review tick age alone cannot mask unmet pregate demand',
  async run(ctx) {
    const root = ctx.universeRoot;
    const at = '2026-12-20T12:30:00Z';
    const config = loadDoctor();
    const home = join(root, 'loop-agents', 'review-loop');
    function write(path: string, data: unknown) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(data));
    }
    write(join(situationDir(root), 'situation.json'), { at, awaitingPregate: 9 });
    const actual = [];
    for (const [time, supply, room] of [
      ['12:18', 0, 1], ['12:15', 0, 1], ['12:11', 0, 1], ['12:11', 1, 1], ['12:11', 1, 10],
    ] as const) {
      write(join(deskRoot(root), 'last-scale.json'), {
        at, lanes: [{ lane: 'pregate', action: room < 9 ? 'over' : 'steady', queued: 9, room, needSlots: Math.max(0, 9 - room) }],
      });
      const tick = `2026-12-20T${time}:00Z`;
      write(join(home, 'last-tick.json'), { at: tick });
      write(join(home, 'review-loop.json'), { kpi: {
        at, review_production_zero: 0, split: { supply, blocked: 0, supplySince: supply ? [tick] : [] },
      } });
      const facts = await observe(root, Date.parse(at), config, {
        idle: async () => ({ idleWithWork: [], stalledHolders: [] }), jobKindZeroSuccess: async () => [], env: { NODE_ENV: 'test' },
      });
      const m = facts.metrics;
      actual.push([m.review_tick_gap_min, m.review_waiting, m.pregate_waiting, m.pregate_desk_room,
        m.pregate_desk_need, m.review_tick_health, diagnoseBottleneck(facts, config).prescription?.metric]);
    }
    const expected = [
      [12, 0, 9, 1, 8, 0, 'pregate_waiting'], [15, 0, 9, 1, 8, 0, 'pregate_waiting'],
      [19, 0, 9, 1, 8, 0, 'pregate_waiting'], [19, 1, 9, 1, 8, 1, 'review_tick_health'],
      [19, 1, 9, 10, 0, 1, 'review_tick_health'],
    ];
    ctx.recorder.event('review-timing', { actual, expected });
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'Unexpected review health or binding prescription', diff: JSON.stringify({ actual, expected }) };
  },
}];
