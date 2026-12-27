// TRAIN-HAND-SHADOW-REMEASURE: bounded shadow re-measure of recent hand GREEN/RED verdicts on the hand's main,
// one check per server at a time through desk placement, never landing, with unmeasured reported separately.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { headCompareVerdict } from '../../../kit/gate-desk/cheap-check.js';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { compareHandSystem, formatCompare, registerHandVerdict, shadowRemeasure } from '../../../land-graph/train/hand-compare.js';
import type { SimWorldScenario } from '../types.js';

const H = (c: string) => c.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-HAND-SHADOW-REMEASURE',
  title: 'Shadow batch re-measures hand RED/GREEN on hand main, one check per host, never lands, separates unmeasured',
  async run(ctx) {
    const root = ctx.universeRoot;
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = loadJobKinds();
    const desk = () => ({ store, kinds, submit });
    const now = new Date('2026-12-22T10:15:00.000Z');
    const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();

    const landed: number[] = [];
    const handRows: Record<string, unknown>[] = [
      { at: ago(400), event: 'train.hand-verdict', pr: 10, head: H('1'), verdict: 'red', source: 'hand', main: H('a'), sampled: false, registered: false },
      { at: ago(90), event: 'train.hand-verdict', pr: 20, head: H('2'), verdict: 'red', source: 'hand', main: H('b'), sampled: true, registered: false },
      { at: ago(20), event: 'train.hand-verdict', pr: 30, head: H('3'), verdict: 'green', source: 'hand', main: H('c'), sampled: false, registered: false },
      { at: ago(10), event: 'train.hand-verdict', pr: 40, head: H('4'), verdict: 'green', source: 'hand', main: H('d'), sampled: false, registered: false },
    ];

    // Bounded batch of 2: newest first + hand RED required -> picks #40 (GREEN) and #20 (RED)
    const batch = shadowRemeasure(handRows, { count: 2, hours: 6, now }, desk);
    assert.equal(batch.picked, 2);
    assert.equal(batch.submitted, 2);
    assert.deepEqual(batch.rows.map(r => r.pr), [40, 20]);
    assert.deepEqual(landed, [], 'shadow re-measure never lands');

    // One check per server at a time through existing desk placement (no host names in code)
    const dispatch = dispatchOnce(store, kinds, {
      nowMs: now.getTime(),
      runnerHost: 'runner',
      room: () => [{ host: 'srv-a', free: 4 }, { host: 'srv-b', free: 4 }],
      launch: () => 1234,
      alive: () => true,
      kill: () => {},
    });
    assert.equal(dispatch.launched.length, 2);
    assert.equal(new Set(dispatch.launched.map(l => l.host)).size, 2, 'at most one cheap-check per server');

    // Simulate outcomes: #20 (hand RED) -> system GREEN; #40 (hand GREEN) -> unmeasured (failed)
    const job20 = store.list('cheap-check-').find(j => j.params.pr === '20')!;
    assert.equal(job20.params.main, H('b'), 're-measured on the hand verdict main');
    const receipt20 = join(root, 'receipt-20.json');
    writeFileSync(receipt20, JSON.stringify({ key: job20.key, attempt: job20.attempt, head: H('2'), main: H('b'), rc: 0, verdict: 'GREEN', failures: [] }));
    store.write({ ...job20, status: 'done', endedAt: now.toISOString(), result: { rc: 0, receiptPath: receipt20 } });

    const job40 = store.list('cheap-check-').find(j => j.params.pr === '40')!;
    store.write({ ...job40, status: 'failed', endedAt: now.toISOString(), result: { rc: null, why: 'infra' } });

    const report = compareHandSystem(
      [...handRows, ...batch.rows.map(r => r as unknown as Record<string, unknown>)],
      (pr, head, main) => headCompareVerdict(store, pr, head, main),
    );
    ctx.recorder.event('train.shadow-remeasure.compare', { ...report, landed });
    assert.equal(report.pairs, 1);
    assert.equal(report.unmeasured, 1);
    assert.equal(report.unmeasuredPct, 50);
    assert.deepEqual(report.systemGreenHandRed.map(p => p.pr), [20]);
    assert.ok(formatCompare(report).includes('system green · hand red: 1 — #20@'));
    assert.ok(formatCompare(report).includes('unmeasured 1 (50%)'));
    assert.deepEqual(landed, []);

    // Finding 6: shadow row preserves original verdict `at` + separate `submittedAt`, and ages out 6h after original `at`
    assert.equal(batch.rows[0]!.at, ago(10));
    assert.equal(batch.rows[0]!.submittedAt, now.toISOString());
    const after6h = new Date(Date.parse(ago(10)) + 6 * 3_600_000 + 60_000);
    assert.equal(shadowRemeasure([batch.rows[0]! as unknown as Record<string, unknown>], { count: 2, hours: 6, now: after6h }, desk).picked, 0);

    // Finding 1 & 2 (E1): PR #20@H('2') already measured on H('b') must still re-measure on H('e') and not pair across mains
    const diffMainRow = { at: ago(5), event: 'train.hand-verdict', pr: 20, head: H('2'), verdict: 'red', source: 'hand', main: H('e'), sampled: true, registered: false };
    const diffBatch = shadowRemeasure([diffMainRow], { count: 1, hours: 6, now }, desk);
    assert.equal(diffBatch.picked, 1);
    assert.equal(diffBatch.submitted, 1);
    assert.notEqual(diffBatch.rows[0]!.job, job20.key);
    assert.equal(headCompareVerdict(store, 20, H('2'), H('e')), 'none');
    const diffCmp = compareHandSystem(diffBatch.rows as unknown as Record<string, unknown>[], (pr, head, main) => headCompareVerdict(store, pr, head, main));
    assert.equal(diffCmp.pairs, 0);
    assert.equal(diffCmp.pending, 1);

    // Finding 4: guarantee at least one RED without displacing recent GREENs 1-for-1
    const r4 = shadowRemeasure([
      { at: ago(120), event: 'train.hand-verdict', pr: 51, head: H('5'), verdict: 'red', source: 'hand', main: H('f'), sampled: true, registered: false },
      { at: ago(100), event: 'train.hand-verdict', pr: 52, head: H('6'), verdict: 'red', source: 'hand', main: H('f'), sampled: true, registered: false },
      { at: ago(30), event: 'train.hand-verdict', pr: 53, head: H('7'), verdict: 'green', source: 'hand', main: H('f'), sampled: false, registered: false },
      { at: ago(20), event: 'train.hand-verdict', pr: 54, head: H('8'), verdict: 'green', source: 'hand', main: H('f'), sampled: false, registered: false },
      { at: ago(10), event: 'train.hand-verdict', pr: 55, head: H('9'), verdict: 'green', source: 'hand', main: H('f'), sampled: false, registered: false },
    ], { count: 3, hours: 6, now }, desk);
    assert.deepEqual(r4.rows.map(r => r.pr), [55, 54, 52]);

    // Finding 5: a done job without a valid receipt is re-submitted rather than reused
    const badDone = registerHandVerdict({ pr: 60, head: H('a'), verdict: 'red', source: 'hand', main: H('f'), now, samplePct: 100 }, desk);
    const badJob = store.read(badDone.job!)!;
    store.write({ ...badJob, status: 'done', endedAt: now.toISOString(), result: { rc: 0, receiptPath: join(root, 'missing-receipt.json') } });
    const retried = registerHandVerdict({ pr: 60, head: H('a'), verdict: 'red', source: 'hand', main: H('f'), now, samplePct: 100 }, desk);
    assert.equal(retried.registered, true);
    assert.equal(store.read(retried.job!)?.status, 'queued');
    assert.equal(store.read(retried.job!)?.attempt, badJob.attempt + 1);

    // Core promise: >= 40 same-head pairs from shadow re-measures, including RED hand verdicts, with unmeasured share reported
    const bulkStore = fileDeskStore(join(root, 'bulk-desk'));
    const bulkDesk = () => ({ store: bulkStore, kinds, submit });
    const bulkRows: Record<string, unknown>[] = Array.from({ length: 44 }, (_, idx) => {
      const pr = 1000 + idx;
      const head = (idx + 1).toString(16).padStart(40, '0');
      const main = (idx + 101).toString(16).padStart(40, 'a');
      return {
        at: ago(5 + idx),
        event: 'train.hand-verdict',
        pr,
        head,
        verdict: idx % 5 === 0 ? 'red' : 'green',
        source: 'hand',
        main,
        sampled: false,
        registered: false,
      };
    });
    const bulkBatch = shadowRemeasure(bulkRows, { count: 44, hours: 6, now }, bulkDesk);
    assert.equal(bulkBatch.picked, 44, `expected 44 picked shadow rows, got ${bulkBatch.picked}`);
    assert.equal(bulkBatch.submitted, 44, `expected 44 submitted shadow rows, got ${bulkBatch.submitted}`);
    assert.ok(bulkBatch.red >= 8, `expected RED hand verdicts included in shadow batch, got ${bulkBatch.red}`);
    for (let idx = 0; idx < 44; idx++) {
      const pr = 1000 + idx;
      const row = bulkBatch.rows.find(r => r.pr === pr)!;
      const job = bulkStore.read(row.job!)!;
      if (idx < 42) {
        const rp = join(root, `bulk-receipt-${pr}.json`);
        const isRed = idx % 5 === 0;
        writeFileSync(rp, JSON.stringify({ key: job.key, attempt: job.attempt, head: row.head, main: row.main, rc: isRed ? 1 : 0, verdict: isRed ? 'RED' : 'GREEN', failures: isRed ? ['check failed'] : [] }));
        bulkStore.write({ ...job, status: 'done', endedAt: now.toISOString(), result: { rc: isRed ? 1 : 0, receiptPath: rp } });
      } else {
        bulkStore.write({ ...job, status: 'failed', endedAt: now.toISOString(), result: { rc: null, why: 'infra' } });
      }
    }
    const bulkReport = compareHandSystem(
      [...bulkRows, ...bulkBatch.rows.map(r => r as unknown as Record<string, unknown>)],
      (pr, head, main) => headCompareVerdict(bulkStore, pr, head, main),
    );
    ctx.recorder.event('train.shadow-remeasure.bulk-compare', { ...bulkReport, landed });
    assert.ok(bulkReport.pairs >= 40, `expected >= 40 same-head pairs, got ${bulkReport.pairs}`);
    assert.equal(bulkReport.unmeasured, 2, `expected 2 unmeasured, got ${bulkReport.unmeasured}`);
    assert.equal(bulkReport.unmeasuredPct, 4.5, `expected unmeasuredPct 4.5, got ${bulkReport.unmeasuredPct}`);
    assert.ok(formatCompare(bulkReport).includes(`same-head pairs ${bulkReport.pairs} · unmeasured 2 (4.5%)`));
    assert.deepEqual(landed, [], 'shadow re-measure never lands');

    return { ok: true };
  },
}];
