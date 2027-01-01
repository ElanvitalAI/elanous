// GOAL-LAND-REPAIR-57250-PROOF — Proves PR #57250 repair: cutReservePct separates per-release usage from non-ledger account usage in grantLlm.
import { join } from 'node:path';
import { grantLlm, release, type AllocDeps } from '../../../allocation/alloc.js';
import { type AllocUsageSnapshot } from '../../../allocation/fold.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DAY_TIME = new Date('2026-11-27T02:00:00.000Z'); // 11:00 KST
const CUT_TIME = new Date('2026-11-26T18:30:00.000Z'); // 03:30 KST

const snap = (codex: number | null, orLeft = 893): AllocUsageSnapshot => ({
  ts: DAY_TIME.getTime(),
  accounts: [
    { provider: 'codex', account: 'team', usedPercent: codex, resetsIn: '2h 0m', status: 'ok' },
    { provider: 'openrouter', account: 'main', usedPercent: null, leftUsd: orLeft, status: 'ok' },
  ],
});

const deps = (path: string, seat: string, now: Date, s: AllocUsageSnapshot | null, readReleaseUsePct?: () => number | null | undefined): AllocDeps => ({
  path,
  now: () => now,
  snapshot: () => s,
  ...(readReleaseUsePct ? { readReleaseUsePct } : {}),
  env: { ELANOUS_TRACK: seat },
  cwd: '/',
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-57250-PROOF',
    title: 'cutReservePct separates per-release usage from non-ledger account usage in grantLlm',
    async run(ctx) {
      // C1 + U1: Daytime release starts at 70%; non-ledger work consumes 10% (account reaches 80%).
      // New work at 80% must still be granted on codex, not stepped down to openrouter.
      const p1 = join(ctx.universeRoot, 'non-ledger-concurrent', 'events.jsonl');
      const cut = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p1, 'REL', DAY_TIME, snap(70)));
      const workAt80 = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p1, 'TC', new Date(DAY_TIME.getTime() + 60_000), snap(80)));
      if (cut.status !== 'granted' || workAt80.status !== 'granted' || workAt80.mode !== 'granted' || (workAt80.resource.type === 'llm' && workAt80.resource.provider !== 'codex')) {
        return simWorldFailure('non-ledger-usage-attributed-to-cut', JSON.stringify({ cut, workAt80 }));
      }

      // Per-release usage (3% release, 7% external -> 80% total) keeps ceiling at 82.65%, so 80% is granted.
      const workWithSmallCut = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p1, 'UX', new Date(DAY_TIME.getTime() + 120_000), snap(80), () => 3));
      if (workWithSmallCut.mode !== 'granted') {
        return simWorldFailure('per-release-small-use-blocked', JSON.stringify(workWithSmallCut));
      }

      // Per-release usage (10%) lowers ceiling to 76%, so 80% steps down to openrouter.
      const workWithLargeCut = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p1, 'UX', new Date(DAY_TIME.getTime() + 180_000), snap(80), () => 10));
      if (workWithLargeCut.mode !== 'stepped-down' || (workWithLargeCut.resource.type === 'llm' && workWithLargeCut.resource.provider !== 'openrouter')) {
        return simWorldFailure('per-release-large-use-not-reserved', JSON.stringify(workWithLargeCut));
      }
      release(cut.id, null, deps(p1, 'REL', new Date(DAY_TIME.getTime() + 240_000), snap(80)));

      // Preservation: night without release at 03:30 KST uses full work ceiling (80% granted).
      const p2 = join(ctx.universeRoot, 'night-no-release', 'events.jsonl');
      const nightWork = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p2, 'TC', CUT_TIME, snap(80)));
      if (nightWork.mode !== 'granted') {
        return simWorldFailure('night-no-release-blocked', JSON.stringify(nightWork));
      }

      ctx.recorder.event('goal-land-repair-57250-proof', {
        workAt80: workAt80.mode,
        workWithSmallCut: workWithSmallCut.mode,
        workWithLargeCut: workWithLargeCut.mode,
        nightWork: nightWork.mode,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 6, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
