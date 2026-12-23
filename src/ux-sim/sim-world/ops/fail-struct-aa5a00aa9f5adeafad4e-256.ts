// FAIL-STRUCT-AA5A00AA9F5ADEAFAD4E-256 — A single unmeasured train check in a quiet window is self-healing
// (the train re-checks unmeasured cars on the next pool hosts — LAND-NO-SPIN b), not a 100% ratio signal.
// The ratio check now requires unmeasured_min (2) rows, like the other absolute guards (batch: 3, requests: 3, eligible: 2).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function runCatch(root: string, now: number, events: Record<string, unknown>[]) {
  const head = 'a'.repeat(40);
  const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();
  mkdirSync(join(root, 'land-graph/train'), { recursive: true });
  writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(0), head, status: 'green' });
  const train = join(root, 'land-graph/train.jsonl');
  for (const e of events) appendJsonl(train, e);
  writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '');
  const unmeasured: string[][] = [];
  let active: string[] = [];
  const ret = catchTick(root, now, {
    snapshot: { at: now, count: 1 },
    decisions: [],
    hosts: () => ['host-a', 'host-b'],
    git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }),
    door: args => {
      if (args[0] === 'fail' && args[2] === 'Unmeasured train checks') unmeasured.push([...args]);
      return { rc: 0, out: '' };
    },
  });
  active = ret.result.active;
  return { unmeasured, active, train };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-AA5A00AA9F5ADEAFAD4E-256',
    title: 'A quiet-window single unmeasured train check no longer fires the 100% ratio signal while a real cluster still alerts',
    async run(ctx) {
      const now = Date.UTC(2026, 11, 21, 19, 41, 4); // the original failure ref timestamp
      const iso = (offsetMin: number) => new Date(now + offsetMin * 60_000).toISOString();

      // 1. The recorded original evidence: exactly one unmeasured train.check row in the 15m window ("1/1").
      //    This is a self-healing host fact (re-checked on the next pool hosts), not a 100% signal — must NOT submit.
      const single = runCatch(join(ctx.universeRoot, 'single'), now, [
        { at: iso(-5), event: 'train.check', pr: 49628, verdict: 'unmeasured', host: 'host-a' },
      ]);
      ctx.recorder.event('single-unmeasured', { active: single.active, unmeasured: single.unmeasured.length });
      if (single.unmeasured.length !== 0 || single.active.some(d => d.includes('Unmeasured train checks'))) {
        return simWorldFailure(JSON.stringify(single.active), 'A single unmeasured check in a quiet window still fired the 100% ratio signal');
      }

      // 2. A real cluster (2/2 unmeasured) still fires — the guard removes the 1-sample flash, not the surveillance.
      //    The observable first-class language of a catchTick hit is result.active (door 'fail submit' fires only from
      //    watchHeal re-submits on later ticks, not on the first tick).
      const cluster = runCatch(join(ctx.universeRoot, 'cluster'), now, [
        { at: iso(-5), event: 'train.check', pr: 49628, verdict: 'unmeasured', host: 'host-a' },
        { at: iso(-4), event: 'train.check', pr: 49529, verdict: 'unmeasured', host: 'host-b' },
      ]);
      ctx.recorder.event('cluster-unmeasured', { active: cluster.active, unmeasured: cluster.unmeasured.length });
      if (!cluster.active.some(d => d.includes('Unmeasured train checks'))) {
        return simWorldFailure(JSON.stringify(cluster.active), 'A real 2/2 unmeasured cluster did not raise the Unmeasured train checks signal');
      }

      // 3. A mixed window (1 unmeasured of 2 checks) stays quiet: unknown=1 < unmeasured_min=2 means the signal is
      //    not sustained even though the raw ratio 50% would exceed 30%.
      const mixed = runCatch(join(ctx.universeRoot, 'mixed'), now, [
        { at: iso(-5), event: 'train.check', pr: 49628, verdict: 'unmeasured', host: 'host-a' },
        { at: iso(-4), event: 'train.check', pr: 49529, verdict: 'green', host: 'host-b' },
      ]);
      ctx.recorder.event('mixed-window', { active: mixed.active, unmeasured: mixed.unmeasured.length });
      if (mixed.active.some(d => d.includes('Unmeasured train checks'))) {
        return simWorldFailure(JSON.stringify(mixed.active), 'A mixed 1-unmeasured-of-2 window fired the ratio signal');
      }

      return { ok: true };
    },
  },
];
