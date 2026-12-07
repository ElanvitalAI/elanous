import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, finish } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { executeFinisherBatch, finisherCandidates, finisherDesk } from '../../../land-graph/finisher-desk.js';
import { jobKey, readBook } from '../../../land-graph/finisher.js';
import { landDesk } from '../../../land-graph/land-desk.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-FINISHER-TO-DESK',
  title: 'A slow finisher leaves the land tick free and its result returns through the desk',
  async run({ universeRoot: stateRoot, recorder, seed }) {
    const kinds = loadJobKinds();
    let time = Date.parse('2026-12-02T08:00:00Z');
    const now = () => new Date(time);
    const store = fileDeskStore(join(stateRoot, 'desk'), () => time);
    const oldHead = 'a'.repeat(40);
    const newHead = 'c'.repeat(40);
    const pr: PrInfo = { number: 42 + seed, head: oldHead, headRef: 'sim/repair', files: ['src/example.ts'],
      title: 'Synthetic PR', author: 'sim', base: 'main', state: 'OPEN', draft: false };
    let refreshes = 0;
    const d: LandDeps = {
      stateRoot, mode: 'live', slots: 0, tickBudgetSec: 600, now, clock: () => time, // #42057: train manager tick budget
      listPrs: async () => [{ ...pr }], prNow: async () => ({ ...pr }),
      receipt: (_n, head) => ({ dir: '', rawDir: '', head, host: 'sim', focused: ['src/example.test.ts'], focusedExit: 0,
        focusedBaseline: { mine: 0, onMain: 0, newFailures: [] } }), // not-policy: synthetic receipt with no baseline failures
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('Unexpected inline land'); }, post: () => {}, record: () => {},
      earlyIntegrate: () => [{ leadPr: 41, leadHead: 'b'.repeat(40), trailingPr: pr.number, trailingHead: oldHead,
        pairKey: 'synthetic-pair', weight: 1, level: 'strong', kind: 'file', files: [], concepts: [], basis: 'Synthetic push', reason: 'Synthetic file overlap' }],
      finisherDesk: finisherDesk(store, kinds, () => time),
      desk: landDesk(store, kinds, () => time),
    };
    const worker = {
      alive: () => true, launchPregate: () => { throw new Error('Unexpected pregate'); },
      refresh: () => {
        refreshes++;
        time += 205_000; // #42057: synthetic duration from the finisher diagnosis
        pr.head = newHead;
        return { result: 'merged' as const, newHead };
      },
    };
    d.finisher = worker;
    const dispatch = () => dispatchOnce(store, kinds, {
      nowMs: time, runnerHost: 'sim', alive: () => true, room: () => [], kill: () => {}, launch: () => 7,
    });
    const first = await tickLand(d);
    const firstKey = first.finisherDesk?.submitted;
    recorder.event('synthetic-finisher-submit', { key: firstKey, refreshes });
    if (!firstKey || refreshes !== 0) return { ok: false, diff: 'The first tick must queue work without running refresh' };
    dispatch();
    const held = await tickLand({ ...d, slots: 1 });
    if (held.decisions[0]?.why !== 'finisher in flight · retry after it settles' || store.list().length !== 1) {
      return { ok: false, diff: 'A running refresh must hold its PR and keep exactly one desk job' };
    }
    finish(store, firstKey, 1, { rc: null, failed: true, why: 'Synthetic worker loss' }, time);
    // The overlap event has been consumed. The durable request must survive its worker.
    const retry = await tickLand({ ...d, earlyIntegrate: undefined });
    const retryKey = retry.finisherDesk?.submitted;
    if (!retryKey || retryKey === firstKey || !retry.finisherDesk?.errors.length) {
      return { ok: false, diff: 'Worker loss must surface and retry without another overlap event' };
    }
    dispatch();
    const job = store.read(retryKey);
    if (job?.status !== 'running') return { ok: false, diff: 'The desk must dispatch the retried finisher' };
    const result = executeFinisherBatch(readBook(stateRoot), finisherCandidates(job), { ...worker, now, hasReceipt: () => null });
    const receiptPath = join(stateRoot, 'worker-receipt.json');
    writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, result }));
    finish(store, job.key, job.attempt, { rc: 0, receiptPath }, time);
    recorder.event('synthetic-finisher-complete', { key: job.key, refreshes, workerSeconds: 205 });
    const done = await tickLand({ ...d, earlyIntegrate: undefined });
    const replay = await tickLand({ ...d, slots: 1, earlyIntegrate: undefined });
    const outcome = readBook(stateRoot).jobs[jobKey(pr.number, oldHead, 'refresh')];
    const successRows = readLedger(stateRoot).filter(r => r.event === 'smart-merge' && r.result === 'auto-merged');
    recorder.event('synthetic-finisher-harvest', { key: job.key, outcome, successRows: successRows.length, submittedLands: replay.desk?.submitted });
    if (done.finisherDesk?.collected[0] !== job.key || replay.finisherDesk?.collected.length || outcome?.newHead !== newHead
      || successRows.length !== 1 || Number(refreshes) !== 1 || replay.desk?.submitted !== 1) {
      return { ok: false, diff: 'Harvest must record one refresh and allow the new head to queue for landing' };
    }
    return { ok: true };
  },
}];
