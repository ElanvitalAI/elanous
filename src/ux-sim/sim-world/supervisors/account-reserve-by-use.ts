// ACCOUNT-RESERVE-BY-USE — Account reserve follows actual release subscription use, not the 03:00-06:30 clock.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { grantLlm, release, type AllocDeps } from '../../../allocation/alloc.js';
import { foldAllocations, type AllocUsageSnapshot } from '../../../allocation/fold.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CUT_TIME = new Date('2026-11-26T18:30:00.000Z'); // 03:30 KST
const DAY_TIME = new Date('2026-11-27T02:00:00.000Z'); // 11:00 KST

const snap = (codex: number | null, orLeft = 893, status = 'ok'): AllocUsageSnapshot => ({
  ts: CUT_TIME.getTime(),
  accounts: [
    { provider: 'codex', account: 'team', usedPercent: codex, resetsIn: '2h 0m', status },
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
    id: 'ACCOUNT-RESERVE-BY-USE',
    title: 'Account reserve follows actual release subscription use, not the 03:00-06:30 clock',
    async run(ctx) {
      // 1. C2 + U1: Night without release at 03:30 KST -> 0% reserved, full work ceiling (85.5%) usable.
      const p1 = join(ctx.universeRoot, 'u1-no-release', 'events.jsonl');
      const nightFree = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p1, 'TC', CUT_TIME, snap(80)));
      if (nightFree.status !== 'granted' || nightFree.mode !== 'granted' || (nightFree.resource.type === 'llm' && nightFree.resource.provider !== 'codex')) {
        return simWorldFailure('c2-night-no-release-blocked', `${nightFree.status}/${nightFree.mode}: ${nightFree.reason}`);
      }

      // 2. U1 + C1: Night with release using little (5%) at 03:30 KST -> only 5% reserved, then 0% between runs.
      const p2 = join(ctx.universeRoot, 'u1-small-release', 'events.jsonl');
      const cutSmall = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p2, 'REL', CUT_TIME, snap(70), () => 0));
      const workAt75 = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p2, 'TC', new Date(CUT_TIME.getTime() + 60_000), snap(75), () => 5));
      if (cutSmall.status !== 'granted' || workAt75.mode !== 'granted') {
        return simWorldFailure('u1-small-release-over-reserved', `cut=${cutSmall.mode} workAt75=${workAt75.mode} (${workAt75.reason})`);
      }
      release(cutSmall.id, { inputTokens: 1000, outputTokens: 200, billing: 'subscription' }, deps(p2, 'REL', new Date(CUT_TIME.getTime() + 120_000), snap(75)));

      release(workAt75.id, null, deps(p2, 'TC', new Date(CUT_TIME.getTime() + 150_000), snap(75)));

      // Next release uses 5% starting at 77% -> 82% (>= 80.75%) steps down; once released, 82% (< 85.5%) is granted again.
      const cut2 = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p2, 'REL', new Date(CUT_TIME.getTime() + 180_000), snap(77), () => 0));
      const workBlocked = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p2, 'TC', new Date(CUT_TIME.getTime() + 240_000), snap(82), () => 5));
      release(cut2.id, { inputTokens: 1000, outputTokens: 200, billing: 'subscription' }, deps(p2, 'REL', new Date(CUT_TIME.getTime() + 300_000), snap(82)));
      const workBetweenRuns = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p2, 'TC', new Date(CUT_TIME.getTime() + 360_000), snap(82)));
      if (workBlocked.mode !== 'stepped-down' || workBetweenRuns.mode !== 'granted') {
        return simWorldFailure('c1-between-runs-stalled', `blocked=${workBlocked.mode} between=${workBetweenRuns.mode}`);
      }

      // 3. C1: Outside 03:00-06:30 (11:00 KST), active release use (10%) still reserves 10%.
      const p3 = join(ctx.universeRoot, 'c1-daytime', 'events.jsonl');
      const dayCut = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p3, 'REL', DAY_TIME, snap(72), () => 0));
      const dayWork = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p3, 'TC', new Date(DAY_TIME.getTime() + 60_000), snap(82), () => 10));
      release(dayCut.id, null, deps(p3, 'REL', new Date(DAY_TIME.getTime() + 120_000), snap(82)));
      if (dayWork.mode !== 'stepped-down') {
        return simWorldFailure('c1-daytime-not-reserved', `dayWork=${dayWork.mode} (${dayWork.reason})`);
      }

      // 4. E1: Use cannot be read -> last value stays and owner is told.
      const p4 = join(ctx.universeRoot, 'e1-unreadable', 'events.jsonl');
      grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p4, 'REL', CUT_TIME, snap(70)));
      let readableUse: number | null = 8;
      const e1First = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p4, 'TC', CUT_TIME, snap(80), () => readableUse));
      readableUse = null;
      const e1Unreadable = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p4, 'TC', new Date(CUT_TIME.getTime() + 60_000), snap(80), () => readableUse));
      const e1SnapNull = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p4, 'TC', new Date(CUT_TIME.getTime() + 120_000), null, () => { throw new Error('EIO'); }));
      if (
        e1First.mode !== 'stepped-down' ||
        e1Unreadable.mode !== 'stepped-down' ||
        !e1Unreadable.alerts.some(a => a.includes('unreadable') && a.includes('8%') && a.includes('owner: OP')) ||
        !e1SnapNull.alerts.some(a => a.includes('unreadable') && a.includes('8%') && a.includes('owner: OP'))
      ) {
        return simWorldFailure('e1-unreadable-not-preserved', JSON.stringify({ e1First: e1First.mode, e1Unreadable: [e1Unreadable.mode, e1Unreadable.alerts], e1SnapNull: e1SnapNull.alerts }));
      }

      // 5. E2: Release starts while account is nearly used up -> new work waits, running work goes on.
      const p5 = join(ctx.universeRoot, 'e2-nearly-full', 'events.jsonl');
      const runningWork = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p5, 'TC', CUT_TIME, snap(82, 0)));
      const e2Cut = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p5, 'REL', new Date(CUT_TIME.getTime() + 60_000), snap(82, 0)));
      const newWork = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p5, 'UX', new Date(CUT_TIME.getTime() + 120_000), snap(87, 0)));
      const beforeFinish = foldAllocations(readResourceLedger(p5), new Date(CUT_TIME.getTime() + 120_000));
      const runningState = beforeFinish.find(r => r.id === runningWork.id)?.state;
      const releasedOk = release(runningWork.id, { inputTokens: 500, outputTokens: 100, billing: 'subscription' }, deps(p5, 'TC', new Date(CUT_TIME.getTime() + 180_000), snap(87, 0)));
      if (runningWork.status !== 'granted' || e2Cut.status !== 'granted' || newWork.status !== 'queued' || runningState !== 'active' || !releasedOk) {
        return simWorldFailure('e2-running-work-stalled', JSON.stringify({ running: runningWork.status, cut: e2Cut.status, newWork: newWork.status, runningState, releasedOk }));
      }

      // Other work alone consumes 10%; the real grant path keeps the account figure separate.
      const p6 = join(ctx.universeRoot, 'mixed-use', 'events.jsonl');
      const other = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p6, 'TC', CUT_TIME, snap(70)));
      const mixedCut = grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p6, 'REL', new Date(CUT_TIME.getTime() + 60_000), snap(70)));
      const mixedWork = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p6, 'UX', new Date(CUT_TIME.getTime() + 120_000), snap(80)));
      if (other.mode !== 'granted' || mixedCut.status !== 'granted' || mixedWork.mode !== 'granted' ||
          !mixedWork.alerts.some(a => a.includes('not measured alone') && a.includes('account figure 80%'))) {
        return simWorldFailure('mixed-use-attributed-to-cut', JSON.stringify(mixedWork));
      }

      // First measure the release alone, then overlap other work and retain that measurement.
      const p7 = join(ctx.universeRoot, 'mixed-after-alone', 'events.jsonl');
      grantLlm({ provider: 'codex', purpose: 'cut' }, deps(p7, 'REL', CUT_TIME, snap(70)));
      const alone = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p7, 'TC', new Date(CUT_TIME.getTime() + 60_000), snap(75), () => 5));
      const together = grantLlm({ provider: 'codex', purpose: 'work' }, deps(p7, 'UX', new Date(CUT_TIME.getTime() + 120_000), snap(80)));
      if (alone.mode !== 'granted' || together.mode !== 'granted' ||
          !together.alerts.some(a => a.includes('not measured alone') && a.includes('account figure 80%'))) {
        return simWorldFailure('mixed-use-lost-last-measurement', JSON.stringify({ alone, together }));
      }
      const state = JSON.parse(readFileSync(join(ctx.universeRoot, 'mixed-after-alone', 'cut-reserve-state.json'), 'utf8'));
      if (state.codex.lastReservePct !== 5 || state.codex.measurement !== 'not measured alone' || state.codex.accountFigurePct !== 80) return simWorldFailure('mixed-use-changed-reserve', JSON.stringify(state));

      ctx.recorder.event('account-reserve-by-use', {
        nightFree: nightFree.mode,
        workAt75: workAt75.mode,
        workBlocked: workBlocked.mode,
        workBetweenRuns: workBetweenRuns.mode,
        dayWork: dayWork.mode,
        e1Alert: e1Unreadable.alerts[0],
        e2NewWork: newWork.status,
        e2RunningState: runningState,
      });
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 11, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
