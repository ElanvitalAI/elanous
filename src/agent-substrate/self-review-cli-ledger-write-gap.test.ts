// REVIEW-RESULT-LEDGER-WRITE-GAP (P1 · 12-17) — a saved head verdict either writes its stage-ledger/review row or names why not.
// Before: 110 review-results/pr-* (12-14~12-17) had no ledgerId and no review row at all — while another writer held the review lock
// past the 1.5 s wait, every transition returned «review ledger busy» and recordSavedReviewStage swallowed it (`catch {}` · undefined).
// Scenes run the real file store and the real lock: a lock held by a live pid that lets go after 6.6 s — longer than the old four
// 1.5 s waits (request·assign·start·result ≈ 6.0 s · old code: zero rows) and inside the retried window (sim of a writer's batch),
// and a lock held for the whole save (edge). The verdict file is always written.
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileReviewLedgerStore, loadReviewStagePolicy, parseReviewStagePolicy } from '../kit/stage-ledger/review.js';
import { persistReviewedResult } from './self-review-cli.js';
import { HEAD_NORMAL, isolateReviewState } from './self-review-cli-test-fixture.js';

const state = isolateReviewState();
const PR = '5591';
const result = { pr: PR, headCommit: HEAD_NORMAL, currentHeadCommit: HEAD_NORMAL, stale: false, reviewed: true,
  reviewer: 'sim-reviewer', model: 'sim-model', verdict: 'pass', mustFix: [], shouldFix: [], securityFindings: [] };

function rowsFor(phase?: string): number {
  const read = fileReviewLedgerStore(state.root).read();
  if (!read.ok) throw new Error(read.error ?? 'review ledger unreadable');
  return read.rows.filter(r => r.subject === `${PR}@${HEAD_NORMAL}` && (!phase || r.phase === phase)).length;
}

/** Hold stage-ledger/review.lock with a live pid; when `releaseAfterMs` is set the holder removes it then (a writer's batch ending). */
function holdLock(releaseAfterMs: number | null): { stop: () => void } {
  const lock = join(state.root, 'stage-ledger', 'review.lock');
  mkdirSync(join(state.root, 'stage-ledger'), { recursive: true });
  const secs = releaseAfterMs === null ? 600 : releaseAfterMs / 1000;
  const child = spawn('sh', ['-c', `sleep ${secs}; rm -f '${lock}'`], { stdio: 'ignore' });
  writeFileSync(lock, String(child.pid));
  return { stop: () => { try { child.kill('SIGKILL'); } catch { /* gone */ } } };
}

async function save(): Promise<Record<string, unknown>> {
  const path = join(state.root, 'review-results', `pr-${PR}-${HEAD_NORMAL.slice(0, 12)}.json`);
  await persistReviewedResult({ enriched: result, pinnedHead: HEAD_NORMAL, pr: PR, canonicalResultPath: path,
    normalized: { result, count: 0 }, lessonSignal: false,
    stageReview: { reviewer: 'sim-reviewer', resultsDir: join(state.root, 'review-results') } });
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

test('scene: free lock → the save writes its review rows and carries the ledgerId', async () => {
  const saved = await save();
  expect(rowsFor('result')).toBe(1);
  expect(typeof saved.ledgerId).toBe('string');
  expect(saved.stageLedgerGap).toBeUndefined();
}, 30_000);

test('scene: lock busy past the four 1.5 s waits (another writer\'s batch) → retried · the result row lands · no gap', async () => {
  const holder = holdLock(6600);
  try {
    const saved = await save();
    expect(rowsFor('result')).toBe(1);
    expect(typeof saved.ledgerId).toBe('string');
    expect(saved.stageLedgerGap).toBeUndefined();
  } finally { holder.stop(); }
}, 60_000);

test('edge: lock busy for the whole save → verdict still saved · stageLedgerGap names busy · one gap row (REVIEW-LEDGER-WRITE-GAP-FU)', async () => {
  const holder = holdLock(null);
  try {
    const saved = await save();
    expect(saved.verdict).toBe('pass');
    expect(saved.ledgerId).toBeUndefined();
    expect(String(saved.stageLedgerGap)).toContain('review ledger busy');
    expect(typeof saved.stageLedgerGapRow).toBe('string');
  } finally { holder.stop(); }
  // the one row is the gap row (a result that reviewed nothing) — never the verdict itself
  expect(rowsFor()).toBe(1);
  expect(rowsFor('result')).toBe(1);
  const read = fileReviewLedgerStore(state.root).read();
  expect(read.rows.find(r => r.subject === `${PR}@${HEAD_NORMAL}`)?.meta).toMatchObject({ reviewed: false, refused: 'stage-ledger-gap', failed: false });
}, 90_000);

test('policy: busy_retries is a policy row (review.yaml) · a bad value refuses the policy', () => {
  const live = loadReviewStagePolicy();
  expect(live.policy?.slot.busyRetries).toBeGreaterThanOrEqual(1);
  const bad = parseReviewStagePolicy({ version: 1, stage: 'review', owner: 'REVIEW-LOOP', door: 'REVIEW-LOOP', paths: [{ id: 'other' }],
    states: ['requested', 'assigned', 'running', 'result', 'consumed'], slot: { required_paths: ['other'], stale_min: 15, busy_retries: -1 },
    projections: { review_results_dir: 'review-results', pr_prefix: 'pr-', triage_prefix: 'triage-' } });
  expect(bad.policy).toBeNull();
  expect(bad.errors.join(' ')).toContain('slot.busy_retries');
});
