// Synthetic 12-22 ledger shape: hand-line comparisons used to be cancelled as pr-closed or stale-head.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cancelStaleHeadJobs, collect, dispatchOnce, fileDeskStore, finish, parseJobKinds, staleHeadWhy, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-COMPARE-OUTLIVES-ITS-PR',
  title: 'Hand comparisons finish after PR closure or head change',
  async run(ctx) {
    const now = 1_735_000_000_000;
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const oldHead = 'a'.repeat(40), base = 'b'.repeat(40);
    const jobs = [101, 102, 103].map(pr => submit(store, kinds, { kind: 'cheap-check', by: 'hand-line', params: { pr: String(pr), head: oldHead, main: base } }, now).job);
    const deps = { nowMs: now + 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 123, room: (lane: string) => lane === 'cheap-check' ? [{ host: 'worker1', free: 1 }, { host: 'worker2', free: 1 }] : [], registryHosts: () => new Set(['worker1', 'worker2']) };
    const first = dispatchOnce(store, kinds, deps);
    const facts = () => ({ fetchedAtMs: now + 2000, heads: new Map<number, string | null>([[102, 'c'.repeat(40)]]) });
    let reads = 0;
    const cancelled = cancelStaleHeadJobs(store, kinds, () => { reads += 1; return facts(); }, now + 3000, 'hq', () => {});
    const staleReasons = jobs.map(j => staleHeadWhy(store.read(j.key)!, kinds, facts())).filter(Boolean);
    const outcomes: number[] = [0, 1, 1];
    for (const job of jobs) {
      if (store.read(job.key)?.status === 'queued') dispatchOnce(store, kinds, { ...deps, nowMs: now + 4000 });
      finish(store, job.key, job.attempt, { rc: outcomes[Number(job.params.pr) - 101]! }, now + 5000);
    }
    const results = collect(store, 'hand-line').map(j => [j.params.pr, j.params.head, j.params.main, j.status, j.result?.rc ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const expected = [['101', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'done', 0], ['102', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'done', 1], ['103', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'done', 1]];
    ctx.recorder.event('hand-compare', { launched: first.launched.length, cancelled, results });
    if (first.launched.length !== 2 || new Set(first.launched.map(j => j.host)).size !== 2) return { ok: false, reason: 'comparisons take at most one place per host', diff: JSON.stringify(first.launched) };
    if (cancelled.length !== 0 || staleReasons.length !== 0 || reads !== 0) return { ok: false, reason: 'hand comparisons must not be cancelled or trigger PR head reads on PR closure or head change', diff: JSON.stringify({ cancelled, staleReasons, reads }) };
    if (JSON.stringify(results) !== JSON.stringify(expected)) return { ok: false, reason: 'closed and changed-head comparisons finish with their pinned result', diff: JSON.stringify({ results, expected, cancelled }) };
    return { ok: true };
  },
}];
