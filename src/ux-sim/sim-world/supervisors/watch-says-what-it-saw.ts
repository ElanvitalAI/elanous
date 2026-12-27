// Watch through the real waker and commitment ledger; only the clock, GitHub and mail are fake.
import { join } from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { armWaker, evaluateWaker, defaultWaitProbes, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-SAYS-WHAT-IT-SAW',
  title: 'Watch claims cite only direct in-window observations',
  async run({ universeRoot, recorder }) {
    let ms = Date.parse('2026-12-18T21:09:00.000Z'), id = 0;
    const now = () => new Date(ms), notices: string[] = [];
    const root = join(universeRoot, 'watch-evidence');
    mkdirSync(root, { recursive: true });
    const ledger = new CommitmentLedger({ root: join(root, 'ledger'), now, newId: () => `c-${++id}`, emit: () => {} });
    let state: 'open' | 'merged' | 'error' = 'open';
    const probes = { ...defaultWaitProbes(), prMerged: async (pr: number) => {
      if (pr !== 47973 || state === 'error') throw new Error('read failed');
      return state === 'merged';
    } };
    const deps: SelfTimerDeps = { root: join(root, 'wakers'), ledger, now, probes, emit: () => {}, newId: () => `w-${++id}`,
      postNotice: async (_seat, body) => { notices.push(body); return notices.length; } };
    const arm = (condition: string) => {
      const entry = ledger.add({ seat: 'TC', sessionId: `s-${id}`, text: 'Watch the requested outcome', evidence: 'request' }).entry;
      return armWaker({ seat: 'TC', commitmentId: entry.id, condition, withinMs: 60_000, autoClose: true }, deps).waker;
    };
    // A conflicting facts row is not a PR read.
    writeFileSync(join(root, 'facts.json'), JSON.stringify({ pr: 47973, state: 'MERGED' }));
    const pr = arm('pr-merged:47973');
    const triggerProbes = defaultConditionProbes({ watchProbes: probes, now });
    const graphOpen = await watchUnitOutput({ ask: 'pr-merged:47973' }, triggerProbes);
    const graphAbsent = await watchUnitOutput({ ask: `file-exists:${join(root, 'absent')}` }, triggerProbes);
    const open = await evaluateWaker('TC', pr.id, deps);
    const openStatus = ledger.get('TC', pr.commitmentId)?.status;
    const missingPath = join(root, 'absent');
    const file = arm(`file:${missingPath}`);
    const absent = await evaluateWaker('TC', file.id, deps);
    state = 'error';
    const failed = await evaluateWaker('TC', pr.id, deps);
    state = 'merged'; ms += 1000;
    const merged = await evaluateWaker('TC', pr.id, deps);
    const path = join(root, 'present'); writeFileSync(path, 'data');
    const existsWatch = arm(`file:${path}`);
    const exists = await evaluateWaker('TC', existsWatch.id, deps);
    const graphMerged = await watchUnitOutput({ ask: 'pr-merged:47973' }, triggerProbes);
    const graphExists = await watchUnitOutput({ ask: `file-exists:${path}` }, triggerProbes);
    const graphFuture = await watchUnitOutput({ ask: 'pr-merged:47973', context: { sinceIso: '2026-12-18T21:10:00.000Z' } }, triggerProbes);
    const late = arm('pr-merged:47973'); ms += 60_000;
    const expired = await evaluateWaker('TC', late.id, deps);
    const checks = {
      falseMerge: open.outcome === 'pending' && openStatus === 'open',
      falseFile: absent.outcome === 'pending' && ledger.get('TC', file.commitmentId)?.status === 'open',
      failed: failed.outcome === 'pending',
      graphFalse: graphOpen.outcome === 'failed' && graphAbsent.outcome === 'failed',
      graphMerged: graphMerged.outcome === 'done' && graphMerged.result.detail === 'PR #47973 merged (source=gh pr view, observedAt=2026-12-18T21:09:01.000Z)',
      graphExists: graphExists.outcome === 'done' && graphExists.result.detail === `file exists ${path} (source=filesystem host=${hostname()}, observedAt=2026-12-18T21:09:01.000Z)`,
      graphFuture: graphFuture.outcome === 'failed' && graphFuture.result.unknown === true,
      merged: merged.outcome === 'fired' && notices.some(n => n.includes('PR #47973 merged (source=gh pr view, observedAt=2026-12-18T21:09:01.000Z)')),
      exists: exists.outcome === 'fired' && notices.some(n => n.includes(`file exists ${path} (source=filesystem host=${hostname()}, observedAt=2026-12-18T21:09:01.000Z)`)),
      late: expired.outcome === 'expired' && ledger.get('TC', late.commitmentId)?.status === 'open',
    };
    recorder.event('watch-observations', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'watch observations did not match', diff: JSON.stringify(checks) };
  },
}];
