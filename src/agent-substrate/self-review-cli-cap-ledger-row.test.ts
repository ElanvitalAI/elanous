// REVIEW-CAP-SAVE-LEDGER-ROW (P0 · 대표 12-17 06:5x «리뷰 원장 멈춘 거») — every saved head verdict writes ONE stage-ledger/review
// result row. Before: the over-cap (OP-allowed) save path saved review-results/pr-* without stageReview, so #47070 · #47088 · #47091
// (cap-override round 8) reached land readers' files but never the review ledger.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileReviewLedgerStore } from '../kit/stage-ledger/review.js';
import { remoteReviewCommand, loadReviewPlacementPolicy } from './review-placement.js';
import { readOpReviewOverCapReason, REVIEW_OVERCAP_REASONS_ENV } from './review-transfer.js';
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

test('REVIEW-CAP-REASON-FROM-LEDGER: OP’s written reason opens an allowed round, and never one that is not allowed', async () => {
  const previousTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  const traffic = process.env.ELANOUS_TRAFFIC_SIGNAL = join(state.root, 'traffic.json');
  try {
    const dir = join(state.root, 'review-results');
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 5; i += 1) {
      const head = String(i).repeat(40);
      writeFileSync(join(dir, `prior-5503-${head.slice(0, 12)}.json`), JSON.stringify({
        pr: '5503', headCommit: head, reviewed: true, verdict: 'pass', mustFix: [],
      }));
    }
    const run = () => runSelfReviewCliCommand(['5503'], { ...OPTS, json: true }, harness().deps);
    const claim = join(dir, 'cap-override-5503.json');
    const ledger = join(state.root, 'review-cap-allow.tsv');
    // a reason without the allowance: refused as before
    writeFileSync(ledger, '12-24 14:33\t5503\tfirst reason\n12-24 14:40\t5503\tnewest reason\n12-24 14:41\t55030\tanother PR\n');
    writeFileSync(traffic, JSON.stringify({ reviewOverCapAllow: [] }));
    expect((await run()).results[0]).toMatchObject({ reviewed: false, refusal: 'waiver-needed' });
    // the allowance without a written reason: refused as before
    writeFileSync(traffic, JSON.stringify({ reviewOverCapAllow: [5503] }));
    writeFileSync(ledger, '12-24 14:41\t55030\tanother PR\n');
    expect((await run()).results[0]).toMatchObject({ reviewed: false, refusal: 'waiver-needed' });
    expect(existsSync(claim)).toBe(false);
    // both: one round, and the claim keeps OP's words
    writeFileSync(ledger, '12-24 14:33\t5503\tfirst reason\n12-24 14:40\t5503\tnewest reason\n12-24 14:41\t55030\tanother PR\n');
    expect((await run()).results[0]).toMatchObject({ reviewed: true, headCommit: HEAD_NORMAL });
    expect(JSON.parse(readFileSync(claim, 'utf8'))).toMatchObject({ pr: '5503', head: HEAD_NORMAL, reason: 'newest reason' });
  } finally {
    if (previousTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL;
    else process.env.ELANOUS_TRAFFIC_SIGNAL = previousTraffic;
  }
}, 180_000);

test('REVIEW-CAP-REASON-FROM-LEDGER: a placed review gets the reason from HQ and never reads its own host’s ledger', () => {
  const root = join(state.root, 'placed');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'review-cap-allow.tsv'), '12-24 14:33\t5504\tthe review host’s own row\n');
  const env = { ELANOUS_REVIEW_PLACED: '1', ELANOUS_TRAFFIC_SIGNAL: join(root, 'traffic.json') } as NodeJS.ProcessEnv;
  expect(readOpReviewOverCapReason('5504', env)).toBeUndefined();
  expect(readOpReviewOverCapReason('5504', { ...env, [REVIEW_OVERCAP_REASONS_ENV]: '{broken' })).toBeUndefined();
  expect(readOpReviewOverCapReason('5504', { ...env, [REVIEW_OVERCAP_REASONS_ENV]: '{"5504":"OP said so"}' })).toBe('OP said so');
  const policy = loadReviewPlacementPolicy();
  const command = remoteReviewCommand(policy, ['5504'], [5504], undefined, undefined, undefined, { 5504: "it's allowed" });
  expect(command).toContain(`${REVIEW_OVERCAP_REASONS_ENV}='{"5504":"it'\\''s allowed"}'`);
  expect(remoteReviewCommand(policy, ['5504'], [5504])).not.toContain(REVIEW_OVERCAP_REASONS_ENV);
});
