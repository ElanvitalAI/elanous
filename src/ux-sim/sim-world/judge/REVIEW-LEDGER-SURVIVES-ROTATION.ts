// Exercise the real review ledger through a synthetic rotation and a torn rotated file.
import { deepStrictEqual, ok } from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { stageLedgerPath } from '../../../kit/stage-ledger/index.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, readJudgeReview, readReviewQueueSummary, recordReviewResult, requestReview, REVIEW_STAGE } from '../../../kit/stage-ledger/review.js';
import { readLandReviewLive, readReviewVerdictLive } from '../../../kit/stage-ledger/review-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TIME = new Date('2026-12-23T00:00:00.000Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LEDGER-SURVIVES-ROTATION',
  title: 'Rotated review ledger preserves queue, landing and verdict while rejecting torn files',
  async run(ctx) {
    try {
      const root = ctx.universeRoot;
      const store = fileReviewLedgerStore(root);
      const policy = loadReviewStagePolicy().policy;
      ok(policy, 'review policy must load');
      const io = { store, policy };
      const ask = { pr: 801, head: HEAD, actor: 'JUDGE-BUTLER', via: 'judge' as const, scope: 'core' };
      ok(requestReview(io, ask, TIME).ok, 'open request written');
      ok(recordReviewResult(io, { pr: 802, head: HEAD, actor: 'OP', via: 'self-review', reviewer: 'terra', reviewed: true, verdict: 'pass', securityFindings: [] }, TIME).ok, 'passing review written');
      const path = stageLedgerPath(root, REVIEW_STAGE);
      renameSync(path, `${path}.1`);
      ok(recordReviewResult(io, { pr: 803, head: HEAD, actor: 'OP', via: 'self-review', reviewer: 'terra', reviewed: true, verdict: 'pass', securityFindings: [] }, TIME).ok, 'new live review written');
      const read = fileReviewLedgerStore(root).read();
      ok(read.ok, 'rotated ledger readable');
      const projection = projectReviewLedger(read.rows);
      const entries = projection.list.map(e => [e.pr, e.state]).sort((a, b) => Number(a[0]) - Number(b[0]));
      const queue = readReviewQueueSummary(projection, { nowMs: TIME.getTime() });
      const land = readLandReviewLive(root, 802, HEAD);
      const verdict = readReviewVerdictLive(root, 802, HEAD.slice(0, 12));
      const judge = readJudgeReview(projection, 802, HEAD);
      ctx.recorder.event('rotation', { entries, queue, land, verdict, judge });
      deepStrictEqual(entries, [[801, 'requested'], [802, 'result'], [803, 'result']]);
      deepStrictEqual(queue, { waiting: 1, running: 0, done: 2, cleared: 2, blocked: 0, cap: null });
      deepStrictEqual(land, { verdict: 'pass', securityFindings: [] });
      deepStrictEqual(verdict, 'pass');
      deepStrictEqual([judge?.state, judge?.verdict, judge?.disposition], ['result', 'pass', 'clear']);
      const again = requestReview(io, ask, TIME);
      ok(again.ok && again.deduped, 'repeated request is deduplicated across rotation');
      writeFileSync(`${path}.1`, '{"torn');
      const torn = fileReviewLedgerStore(root).read();
      ctx.recorder.event('torn-rotated-file', { ok: torn.ok, error: torn.error });
      deepStrictEqual(torn.ok, false, 'torn rotated file is a read failure');
      ok(torn.error, 'read failure explains the error');
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 1, costUsd: 0, timeMs: 0 });
      return { ok: true };
    } catch (error) {
      const diff = error instanceof Error ? error.message : String(error);
      return simWorldFailure(diff, diff);
    }
  },
}];
