// REVIEW-CAP-SAVE-LEDGER-ROW (P0 · 대표 12-17 06:5x «리뷰 원장 멈춘 거») — every saved head verdict writes ONE stage-ledger/review
// result row. Before: the over-cap (OP-allowed) save path saved review-results/pr-* without stageReview, so #47070 · #47088 · #47091
// (cap-override round 8) reached land readers' files but never the review ledger.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileReviewLedgerStore } from '../kit/stage-ledger/review.js';
import { runSelfReviewCliCommand } from './self-review-cli.js';
import { HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();

function resultRows(pr: number) {
  const read = fileReviewLedgerStore(state.root).read();
  if (!read.ok) throw new Error(read.error ?? 'review ledger unreadable');
  return read.rows.filter(r => r.phase === 'result' && r.subject === `${pr}@${HEAD_NORMAL}`);
}

test('scene: one completed review → one review-ledger result row (ordinary save)', async () => {
  const h = harness();
  const outcome = await runSelfReviewCliCommand(['5511'], { ...OPTS, json: true }, h.deps);
  expect(outcome.failed).toBe(0);
  expect(resultRows(5511)).toHaveLength(1);
}, 180_000);

test('scene: an OP-allowed over-cap review saves its head verdict AND its review-ledger row (regression #47070)', async () => {
  const previousTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  process.env.ELANOUS_TRAFFIC_SIGNAL = join(state.root, 'traffic.json');
  try {
    const dir = join(state.root, 'review-results');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i += 1) {
      const head = String(i).repeat(40);
      writeFileSync(join(dir, `prior-5502-${head.slice(0, 12)}.json`), JSON.stringify({
        pr: '5502', headCommit: head, reviewed: true, verdict: 'pass', mustFix: [],
      }));
    }
    writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [5502] }));
    const h = harness();
    const outcome = await runSelfReviewCliCommand(['5502'], {
      ...OPTS, json: true, overCapReason: 'OP allow ledger-row regression',
    }, h.deps);
    expect(outcome.failed).toBe(0);
    expect(outcome.results[0]).toMatchObject({ reviewed: true, headCommit: HEAD_NORMAL });
    const saved = join(dir, `pr-5502-${HEAD_NORMAL.slice(0, 12)}.json`);
    expect(existsSync(saved)).toBe(true);
    const rows = resultRows(5502);
    expect(rows).toHaveLength(1);
    // the saved file and the ledger row share one id (land readers join on it)
    expect(JSON.parse(readFileSync(saved, 'utf8'))).toMatchObject({ ledgerId: rows[0]!.id });
  } finally {
    if (previousTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
    else process.env.ELANOUS_TRAFFIC_SIGNAL = previousTraffic;
  }
}, 180_000);
