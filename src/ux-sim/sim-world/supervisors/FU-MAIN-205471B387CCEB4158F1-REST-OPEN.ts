import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPulse, type PulseExtra, type PulseProbes } from '../../../loops/op-pulse-run.js';
import type { PulseMeasure } from '../../../loops/op-pulse.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-205471B387CCEB4158F1-REST-OPEN',
  title: 'A green pulse records its goal without a turn, while gaps still produce a turn',
  async run(ctx) {
    const clock = new Date('2026-11-25T03:00:00Z');
    let measure: PulseMeasure = { at: clock.toISOString(), version: '0.3.37', landedPerH: 54, greenPerH: 12,
      judgeQueue: 2, judgeWaitMedianMin: 10, budget: ['codex ok'], unmeasured: [],
      spaces: [{ space: 'TC', landedPerH: 14, greenPerH: 7, hands: 3, idleWithWork: 0, readyCells: 9, blockedCells: 0 }] };
    const extra: PulseExtra = { landed3hPerH: 20, green3hPerH: null, readyBacklog: 9, openInScope: 10,
      demand: { newP0PerH: 0, baselineP0PerH: 1, activeRequirements: 1, readyBacklogGrowthPerH: 0 },
      gateWaitMin: null, reviewWaitMin: null, landQueue: null };
    const probes: PulseProbes = { now: () => clock, localHour: () => 14, schedules: () => [],
      measure: async () => ({ measure, extra }), crownMails: () => [] };
    const root = join(ctx.universeRoot, 'pulse-proof');
    const io = { rhythmPath: join(import.meta.dir, '../../../../graphs/triggers/op-pulse.rhythm.yaml'),
      seatState: join(root, 'seat'), stateRoot: join(root, 'state') };
    const green = await runPulse(probes, { ...io, window: 'w1', stage: 'live' });
    const ledger = readFileSync(join(root, 'state', 'loops', 'op-pulse.jsonl'), 'utf8');
    const table = readFileSync(green.tablePath, 'utf8');
    const noInbox = !existsSync(join(root, 'seat', 'OP', 'pulse', 'inbox.json'));
    measure = { ...measure, landedPerH: 6, spaces: [{ space: 'UX', landedPerH: 1, greenPerH: 0,
      hands: 3, idleWithWork: 5, readyCells: 1, blockedCells: 2 }] };
    const gap = await runPulse(probes, { ...io, window: 'w2', stage: 'live' });
    const checks = { green: green.outcome === 'green', noTurn: green.brief === null && noInbox,
      goal: ledger.includes('"goal":"met","window":"w1"'), heartbeat: table.includes('전부 초록'),
      gapTurn: gap.outcome === 'turn' && typeof gap.brief === 'string'
        && gap.brief.includes('- FED · landed/h = 6 (목표 ≥ 50)')
        && gap.brief.includes('- UX · idle-with-work = 5 (목표 ≤ 3)') };
    ctx.recorder.event('pulse-proof', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'pulse-regression', diff: JSON.stringify(checks) };
  },
}];
