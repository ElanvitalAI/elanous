import { hostname } from 'node:os';
import { liveRepairConductorFleet } from '../elan-implement/live.js';
import { landRepairAsk } from '../elan-organ/form-source.js';
import { readPrReviewRows } from '../review-loop/r1-eval.js';
import { directionRowOf, loadReviewRoundsPolicy, readRoundsLedger } from '../review-rounds/index.js';
import { finish, submit } from './index.js';
import { liveDeskPrHeads, liveDeskStore, loadJobKinds } from './live.js';

export function repairPorts(root: string, now: Date) {
  const store = liveDeskStore(root), by = loadReviewRoundsPolicy().notify.directionTo;
  return {
    repair(pr: number, head: string) {
      return submit(store, loadJobKinds(), { kind: 'review-repair', by, params: { pr: String(pr), head, exclude_hq: 'true' } }, +now).job.key;
    },
    async dead(key: string) {
      const job = store.read(key);
      if (!job || job.status === 'lost' || job.status === 'failed') return true;
      if (job.status !== 'done' || !job.result?.outTail) return false;
      const result = await liveRepairConductorFleet(root).collect(job.result.outTail);
      return 'state' in result && result.state === 'failed';
    },
  };
}

// Desk runner hands off one contracted repair to the conductor. Only the fleet checks out the PR branch.
export async function runReviewRepair(root: string, key: string, attempt?: number, heads = liveDeskPrHeads(root, Date.now())?.heads) {
  const store = liveDeskStore(root);
  const job = store.withLock(key, () => {
    const j = store.read(key);
    if (!j?.host || j.kind !== 'review-repair' || j.status !== 'running' || (attempt !== undefined && j.attempt !== attempt)
      || (j.runner?.pid && j.runner.pid !== process.pid)) return;
    store.write({ ...j, runner: { ...j.runner, host: hostname(), pid: process.pid } });
    return j;
  });
  if (!job) return store.read(key);
  try {
    const p = loadReviewRoundsPolicy();
    const pr = Number(job.params.pr), head = job.params.head!;
    const d = directionRowOf(readRoundsLedger(root, p), pr);
    const latest = readPrReviewRows(pr, root).at(-1);
    if (!p.enabled || !d || d.by !== p.notify.directionTo || job.by !== d.by || d.choice !== 'fleet-repair'
      || d.head !== head || heads?.get(pr) !== head || latest?.head !== head || !/^[a-f0-9]{40}$/u.test(head)
      || latest.file !== `pr-${pr}-${head.slice(0, 12)}.json` || latest.row.verdict !== 'fail' || !Array.isArray(latest.row.mustFix) || !latest.row.mustFix.length)
      throw new Error('Repair no longer authorized for this head');
    const goal = landRepairAsk(pr, head, 'review-must-fix', latest.row.mustFix.join(' '));
    const r = await liveRepairConductorFleet(root).spawn({ owner: d.by, target: 'child-harness', goal, params: { deskHost: job.host } });
    if (!r.ok) throw new Error(r.refused);
    return finish(store, key, job.attempt, { rc: 0, outTail: r.workerId }, Date.now());
  } catch (error) {
    return finish(store, key, job.attempt, { rc: 1, failed: true, why: String(error) }, Date.now());
  }
}
