import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveKeepMs, collect, finish, launchKey, submit, type Job } from '../../../kit/gate-desk/index.js';
import { deskRoot, liveDeskStore, liveDispatch, liveSubmitAsk, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { processBorn } from '../../../kit/gate-desk/runner.js';
import { findSameHeadPregateReceipt, pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T10:00:00Z');
const boundary = { room: () => [], launch: () => null };
const scene = (id: string, title: string, run: SimWorldScenario['run']): SimWorldScenario => ({ id, title, run });

function seedEnded(root: string, count: number, endedMs: number): { greenKey: string; redKey: string; greenPr: number; greenHead: string; redPr: number; redHead: string } {
  const kinds = loadJobKinds();
  const store = liveDeskStore(root);
  const jobsDir = join(deskRoot(root), 'jobs');
  mkdirSync(jobsDir, { recursive: true });
  const pregate = kinds.kinds.get('pregate-light')!;
  const iso = new Date(endedMs).toISOString();
  let greenKey = '', redKey = '', greenPr = 0, greenHead = '', redPr = 0, redHead = '';
  for (let i = 1; i <= count; i++) {
    const pr = 100_000 + i;
    const head = i.toString(16).padStart(40, '0');
    const params = { pr: String(pr), head };
    const key = launchKey(pregate, params);
    const isGreen = i === 1;
    const isRed = i === 2;
    let receiptPath: string | undefined;
    if (isGreen) {
      greenKey = key; greenPr = pr; greenHead = head;
      const rDir = join(pregateLaneDir('PREGATE-GREEN', root), `${pr}-${head.slice(0, 12)}-sim`);
      writePregateReceipt(rDir, { pr, head, verdict: 'GREEN', rc: 0, host: 'sim-host' });
      writeFileSync(join(rDir, 'focused.raw'), 'ok\n');
      receiptPath = join(rDir, 'receipt.json');
    } else if (isRed) {
      redKey = key; redPr = pr; redHead = head;
    }
    const job: Job = {
      schema: 1, key, kind: 'pregate-light', by: 'SIM', params,
      status: isRed ? 'done' : i % 5 === 0 ? 'cancelled' : 'done',
      attempt: 1, submittedAt: iso, queuedAt: iso, updatedAt: iso, endedAt: iso,
      ...(isGreen ? { result: { rc: 0, receiptPath } } : isRed ? { result: { rc: 1, why: 'red' } } : { result: { rc: 0 } }),
    };
    writeFileSync(join(jobsDir, `${key}.json`), JSON.stringify(job));
  }
  return { greenKey, redKey, greenPr, greenHead, redPr, redHead };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DESK-TRIM-OLD-ENDED', '10,000 old ended rows move to archive, receipt lookup, same-head reuse and resubmission keep working, and tick time drops', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds();
    const keepMs = archiveKeepMs(kinds.desk);
    const oldMs = NOW - keepMs - 60_000;
    const recentMs = NOW - 60_000;
    const seeded = seedEnded(universeRoot, 10_000, oldMs);
    const store = liveDeskStore(universeRoot);
    for (let i = 1; i <= 5; i++) {
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(200_000 + i), head: (200_000 + i).toString(16).padStart(40, '0') } }, recentMs);
      store.write({ ...job, status: 'running', startedAt: new Date(recentMs).toISOString() });
      finish(store, job.key, job.attempt, { rc: 0 }, recentMs);
    }

    const t0 = performance.now();
    const r1 = liveDispatch(universeRoot, NOW, boundary);
    const beforeMs = Math.round((performance.now() - t0) * 100) / 100;

    const jobsLeft = readdirSync(join(deskRoot(universeRoot), 'jobs')).filter((f) => f.endsWith('.json'));
    const t1 = performance.now();
    const r2 = liveDispatch(universeRoot, NOW + 1_000, boundary);
    const afterMs = Math.round((performance.now() - t1) * 100) / 100;
    recorder.event('desk-trim-timing', { beforeRows: 10_005, removed: r1.removed, afterRows: jobsLeft.length, beforeMs, afterMs });

    // 1. Receipt lookup on archived job
    const archivedGreen = store.read(seeded.greenKey);
    const receiptOk = !!archivedGreen?.result?.receiptPath && existsSync(archivedGreen.result.receiptPath)
      && (JSON.parse(readFileSync(archivedGreen.result.receiptPath, 'utf8')) as { verdict?: string }).verdict === 'GREEN';

    // 2. Same-head reuse on archived job via liveSubmitAsk
    const reusedAsk = liveSubmitAsk(store, kinds, universeRoot,
      { kind: 'pregate-light', by: 'COS', params: { pr: String(seeded.greenPr), head: seeded.greenHead } },
      NOW + 2_000,
      {
        find: (pr, head) => {
          const r = findSameHeadPregateReceipt(universeRoot, pr, head);
          return r ? { dir: r.dir, mtimeMs: typeof r.mtimeMs === 'number' ? r.mtimeMs : null, localRaw: existsSync(join(r.dir, 'focused.raw')) } : null;
        },
      });
    const sameHeadOk = !!reusedAsk.answered && reusedAsk.answered.job.result?.rc === 0;

    // 3. Resubmission on archived failed/red job
    const resubmitted = submit(store, kinds,
      { kind: 'pregate-light', by: 'OP', params: { pr: String(seeded.redPr), head: seeded.redHead, infra_retry: '1' } },
      NOW + 2_000);
    const resubmitOk = resubmitted.requeued && !resubmitted.reused && resubmitted.job.attempt === 2 && store.read(seeded.redKey)?.status === 'queued';

    const ok = r1.removed === 10_000 && jobsLeft.length === 5 && r2.removed === 0 && receiptOk && sameHeadOk && resubmitOk;
    return { ok, diff: `trim=${r1.removed}, jobsLeft=${jobsLeft.length}, r2=${r2.removed}, receiptOk=${receiptOk}, sameHeadOk=${sameHeadOk}, resubmitOk=${resubmitOk}` };
  }),

  scene('DESK-TRIM-KEEPS-RUNNING', 'Running and queued rows stay in jobs/ regardless of age; only ended rows past archive_after_days move', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds();
    const store = liveDeskStore(universeRoot);
    const veryOldMs = NOW - archiveKeepMs(kinds.desk) * 10;
    const oldIso = new Date(veryOldMs).toISOString();

    const queued = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '3001', head: 'a'.repeat(40) } }, veryOldMs).job;
    const runningSub = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '3002', head: 'b'.repeat(40) } }, veryOldMs).job;
    store.write({
      ...runningSub, status: 'running', host: 'sim-host', startedAt: oldIso, updatedAt: oldIso,
      runner: { host: 'sim-host', pid: process.pid, born: processBorn(process.pid) ?? undefined },
    });
    const endedSub = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '3003', head: 'c'.repeat(40) } }, veryOldMs).job;
    store.write({ ...endedSub, status: 'running', startedAt: oldIso });
    finish(store, endedSub.key, endedSub.attempt, { rc: 0 }, veryOldMs);

    const r = liveDispatch(universeRoot, NOW, boundary);
    const liveKeys = store.list().map((j) => j.key).sort();
    const expectedKeys = [queued.key, runningSub.key].sort();
    recorder.event('desk-trim-keeps-running', { removed: r.removed, liveKeys, expectedKeys });
    const ok = r.removed === 1 && JSON.stringify(liveKeys) === JSON.stringify(expectedKeys) && !!store.read(endedSub.key);
    return { ok, diff: `removed=${r.removed}, liveKeys=${JSON.stringify(liveKeys)}` };
  }),

  scene('DESK-TRIM-TORN-WRITE', 'A torn archive write and pending intent recover on the next desk pass without losing or duplicating rows', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds();
    const store = liveDeskStore(universeRoot);
    const oldMs = NOW - archiveKeepMs(kinds.desk) - 60_000;
    const jobs: Job[] = [];
    for (let i = 1; i <= 3; i++) {
      const sub = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(4000 + i), head: String(i).repeat(40) } }, oldMs).job;
      store.write({ ...sub, status: 'running', startedAt: new Date(oldMs).toISOString() });
      jobs.push(finish(store, sub.key, sub.attempt, { rc: 0 }, oldMs)!);
    }

    const archiveDir = join(deskRoot(universeRoot), 'archive');
    mkdirSync(archiveDir, { recursive: true });
    // Simulate a crash after pending.jsonl was written and while appending to jobs.jsonl (1 complete + 1 torn line, no trailing newline)
    writeFileSync(join(archiveDir, 'pending.jsonl'), `${jobs.map((j) => JSON.stringify(j)).join('\n')}\n`);
    writeFileSync(join(archiveDir, 'jobs.jsonl'), `${JSON.stringify(jobs[0])}\n{"schema":1,"key":"torn-partial`);

    const r1 = liveDispatch(universeRoot, NOW, boundary);
    const r2 = liveDispatch(universeRoot, NOW + 1_000, boundary);
    const archivedLines = readFileSync(join(archiveDir, 'jobs.jsonl'), 'utf8').split('\n').filter(Boolean);
    const archivedKeys = archivedLines.map((l) => (JSON.parse(l) as Job).key).sort();
    const allReadable = jobs.every((j) => store.read(j.key)?.key === j.key);
    const pendingGone = !existsSync(join(archiveDir, 'pending.jsonl'));
    const jobsEmpty = store.list().length === 0;
    recorder.event('desk-trim-torn-write', { r1Removed: r1.removed, r2Removed: r2.removed, archivedCount: archivedLines.length, pendingGone, jobsEmpty, allReadable });

    const ok = jobsEmpty && pendingGone && archivedLines.length === 3 && r2.removed === 0 && allReadable
      && JSON.stringify(archivedKeys) === JSON.stringify(jobs.map((j) => j.key).sort());
    return { ok, diff: `archived=${archivedLines.length}, pendingGone=${pendingGone}, jobsEmpty=${jobsEmpty}, allReadable=${allReadable}` };
  }),

  scene('DESK-TRIM-COLLECT-ARCHIVED', 'Uncollected ended jobs moved to archive can still be collected once via collect(), and resubmitted jobs are not double-collected', async ({ universeRoot, recorder }) => {
    const kinds = loadJobKinds();
    const store = liveDeskStore(universeRoot);
    const keepMs = archiveKeepMs(kinds.desk);
    const oldMs = NOW - keepMs - 60_000;
    const oldIso = new Date(oldMs).toISOString();

    const pGreen = { pr: '5001', head: '1'.repeat(40) };
    const pRed = { pr: '5002', head: '2'.repeat(40) };
    const pOther = { pr: '5003', head: '3'.repeat(40) };

    const jGreen = submit(store, kinds, { kind: 'pregate-light', by: 'COLLECTOR', params: pGreen }, oldMs).job;
    store.write({ ...jGreen, status: 'running', startedAt: oldIso });
    finish(store, jGreen.key, jGreen.attempt, { rc: 0 }, oldMs);

    const jRed = submit(store, kinds, { kind: 'pregate-light', by: 'COLLECTOR', params: pRed }, oldMs).job;
    store.write({ ...jRed, status: 'running', startedAt: oldIso });
    finish(store, jRed.key, jRed.attempt, { rc: 1, why: 'red' }, oldMs);

    const jOther = submit(store, kinds, { kind: 'pregate-light', by: 'OTHER', params: pOther }, oldMs).job;
    store.write({ ...jOther, status: 'running', startedAt: oldIso });
    finish(store, jOther.key, jOther.attempt, { rc: 0 }, oldMs);

    const r1 = liveDispatch(universeRoot, NOW, boundary);
    const jobsLeft = store.list().length;

    let ackThrew = false;
    try {
      collect(store, 'COLLECTOR', () => { throw new Error('ack-boom'); });
    } catch {
      ackThrew = true;
    }

    const first = collect(store, 'COLLECTOR');
    const second = collect(store, 'COLLECTOR');

    const resub = submit(store, kinds, { kind: 'pregate-light', by: 'COLLECTOR', params: { ...pRed, infra_retry: '1' } }, NOW + 1_000);
    const whileQueued = collect(store, 'COLLECTOR');

    store.write({ ...resub.job, status: 'running', startedAt: new Date(NOW + 2_000).toISOString() });
    finish(store, resub.job.key, resub.job.attempt, { rc: 0 }, NOW + 3_000);
    const laterMs = NOW + 3_000 + keepMs + 60_000;
    const r2 = liveDispatch(universeRoot, laterMs, boundary);
    const afterRetryFirst = collect(store, 'COLLECTOR');
    const afterRetrySecond = collect(store, 'COLLECTOR');

    const otherFirst = collect(store, 'OTHER');
    const otherSecond = collect(store, 'OTHER');

    recorder.event('desk-trim-collect-archived', {
      r1Removed: r1.removed, jobsLeft, ackThrew,
      firstKeys: first.map((j) => j.key).sort(),
      secondCount: second.length,
      whileQueuedCount: whileQueued.length,
      r2Removed: r2.removed,
      afterRetryAttempts: afterRetryFirst.map((j) => `${j.key}#${j.attempt}`),
      afterRetrySecondCount: afterRetrySecond.length,
      otherCount: otherFirst.length,
      otherSecondCount: otherSecond.length,
    });

    const ok = r1.removed === 3 && jobsLeft === 0 && ackThrew
      && JSON.stringify(first.map((j) => j.key).sort()) === JSON.stringify([jGreen.key, jRed.key].sort())
      && second.length === 0
      && whileQueued.length === 0
      && r2.removed === 1
      && afterRetryFirst.length === 1 && afterRetryFirst[0]!.key === jRed.key && afterRetryFirst[0]!.attempt === 2
      && afterRetrySecond.length === 0
      && otherFirst.length === 1 && otherFirst[0]!.key === jOther.key
      && otherSecond.length === 0;
    return { ok, diff: `first=${first.length}, second=${second.length}, whileQueued=${whileQueued.length}, afterRetry=${afterRetryFirst.length}, other=${otherFirst.length}` };
  }),
];
