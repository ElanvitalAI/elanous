// FAIL-STRUCT-97F3B4A70EC83C3C7335-13 — Director catch counts individual landings and ignores parked queue lines for Train stalled
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function runCatch(root: string, now: number, queueLines: string[], events: Record<string, unknown>[]) {
  const head = 'a'.repeat(40);
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();
  mkdirSync(join(root, 'land-graph/train'), { recursive: true });
  writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(0), head, status: 'green' });
  const train = join(root, 'land-graph/train.jsonl');
  for (const e of events) appendJsonl(train, e);
  writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), queueLines.join('\n') + (queueLines.length ? '\n' : ''));
  const stalls: string[][] = [];
  catchTick(root, now, {
    snapshot: { at: now, count: 1 },
    decisions: [],
    hosts: () => ['host-a', 'host-b'],
    git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
    door: args => {
      if (args[0] === 'fail' && args[2] === 'Train stalled') stalls.push([...args]);
      return { rc: 0, out: '' };
    },
  });
  return { stalls, train };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-97F3B4A70EC83C3C7335-13',
    title: 'Director catch counts individual landings and ignores parked queue lines for Train stalled',
    async run(ctx) {
      const now = Date.UTC(2026, 11, 22, 6, 0, 0);
      const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();

      // 1. Individual landing within stall_min (15m) satisfies landing progress even while another green-intake PR waits.
      const ind = runCatch(join(ctx.universeRoot, 'individual'), now,
        ['102|p1 green-intake head=bbbbbbbbbbbb'],
        [
          { at: iso(-20), event: 'train.green-intake', pr: 101 },
          { at: iso(-20), event: 'train.green-intake', pr: 102 },
          { at: iso(-5), event: 'individual.landed', lane: 'individual', pr: 101, head: 'a'.repeat(40) },
        ]);
      ctx.recorder.event('individual-landed', { stalls: ind.stalls.length });
      if (ind.stalls.length !== 0) {
        return simWorldFailure(JSON.stringify(ind.stalls), 'individual.landed within stall_min still fired Train stalled');
      }

      // 2. Parked queue lines carrying green-intake in their operator memo do not trigger Train stalled.
      const parked = runCatch(join(ctx.universeRoot, 'parked'), now,
        [
          '201|p1 green-intake head=cccccccccccc · parked: review-required',
          '202|p1 green-intake head=dddddddddddd · parked: repair-lane head=dddddddddddd',
          '203|p1 green-intake head=eeeeeeeeeeee · reboard-wait: no GREEN receipt',
        ],
        [
          { at: iso(-20), event: 'train.green-intake', pr: 201 },
          { at: iso(-20), event: 'train.green-intake', pr: 202 },
          { at: iso(-20), event: 'train.green-intake', pr: 203 },
        ]);
      ctx.recorder.event('parked-only', { stalls: parked.stalls.length });
      if (parked.stalls.length !== 0) {
        return simWorldFailure(JSON.stringify(parked.stalls), 'Parked queue lines still fired Train stalled');
      }

      // 3. A genuinely waiting unparked green-intake car with no landings in 15m still fires Train stalled.
      const real = runCatch(join(ctx.universeRoot, 'real-stall'), now,
        ['301|p1 green-intake head=ffffffffffff'],
        [{ at: iso(-20), event: 'train.green-intake', pr: 301 }]);
      ctx.recorder.event('real-stall', { stalls: real.stalls.length });
      const expected = ['fail', 'submit', 'Train stalled', '--kind', 'loop', '--ref', 'land', '--by', 'FED-AUDITOR',
        '--evidence', `${real.train} no landings in 15m`];
      if (JSON.stringify(real.stalls) !== JSON.stringify([expected])) {
        return simWorldFailure(JSON.stringify(real.stalls), 'Real stall did not fire expected Train stalled failure');
      }

      return { ok: true };
    },
  },
];
