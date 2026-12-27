import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coreFindingsDisagree, runReviewWave, type ReviewWaveBrain, type ReviewWavePr } from './review-wave.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, memoryReviewLedgerStore, projectReviewLedger, reviewSubject, type ReviewIo } from '../stage-ledger/review.js';
import { catalogRouteModelId } from '../resource-facts/llm-catalog.js';

const sha = (n: number): string => n.toString(16).padStart(40, '0');

const REVIEWERS: ReviewWaveBrain[] = [
  { id: 'rev-claude', provider: 'claude', model: 'claude-sonnet-4' },
  { id: 'rev-codex', provider: 'codex', model: 'gpt-5.4-codex' },
  { id: 'rev-grok', provider: 'grok', model: 'grok-4' },
  { id: 'rev-gemini', provider: 'gemini', model: 'gemini-2.5-pro' },
];

test('runReviewWave rejects the author session and accepts a new session from the same maker', async () => {
  const policy = loadReviewStagePolicy().policy!;
  const pr: ReviewWavePr = { pr: 1, head: sha(101), branch: 'b1', authorMaker: 'claude', authorSessionId: 'author' };
  const review = (sessionId: string) => runReviewWave(
    { batch: 'session-check', captain: 'CAP', base: sha(1), prs: [pr], reviewIo: { store: memoryReviewLedgerStore(), policy, pidAlive: () => true } },
    {
      now: () => 1_700_000_000_000,
      reviewers: [REVIEWERS[0]!],
      currentHead: () => pr.head,
      runReview: async ({ brain }) => ({ verdict: 'pass', findings: [], sessionId, answeredBy: [{ provider: brain.provider, model: brain.model }] }),
    },
  );
  const same = await review('author');
  expect(same.ok).toBe(false);
  expect(same.results[0]!.reason).toContain('unknown or matching conversation');
  const different = await review('reader');
  expect(different.ok).toBe(true);
  expect(different.results[0]!.sameCompany).toBe(true);
});

test('runReviewWave rejects empty PR list, invalid places, unknown conversations, and pass with open core findings', async () => {
  const policy = loadReviewStagePolicy().policy!;
  const io: ReviewIo = { store: memoryReviewLedgerStore(), policy, pidAlive: () => true };

  const empty = await runReviewWave(
    { batch: 'b0', captain: 'CAP', base: sha(1), prs: [], reviewIo: io },
    { now: () => 1_700_000_000_000, reviewers: REVIEWERS, currentHead: () => sha(1), runReview: async () => ({ verdict: 'pass', findings: [] }) },
  );
  expect(empty.ok).toBe(false);
  expect(empty.error).toContain('no pull requests');

  const pr1: ReviewWavePr = { pr: 1, head: sha(101), branch: 'b1', authorMaker: 'claude', authorSessionId: 'maker' };
  const noIndep = await runReviewWave(
    { batch: 'b1', captain: 'CAP', base: sha(1), prs: [pr1], reviewIo: io },
    {
      now: () => 1_700_000_000_000,
      reviewers: [{ id: 'only-claude', provider: 'claude', model: 'claude-sonnet-4' }],
      currentHead: () => sha(101),
      runReview: async () => ({ verdict: 'pass', findings: [] }),
    },
  );
  expect(noIndep.ok).toBe(false);
  expect(noIndep.results[0]!.status).toBe('failed');
  expect(noIndep.results[0]!.verdictApplied).toBe(false);

  const badPass = await runReviewWave(
    { batch: 'b2', captain: 'CAP', base: sha(1), prs: [pr1], reviewIo: io },
    {
      now: () => 1_700_000_000_000,
      reviewers: [REVIEWERS[1]!],
      currentHead: () => sha(101),
      runReview: async () => ({ verdict: 'pass', findings: [{ class: 'core', text: 'open bug' }] }),
    },
  );
  expect(badPass.ok).toBe(false);
  expect(badPass.results[0]!.status).toBe('failed');
});

test('coreFindingsDisagree detects core finding disagreement and runReviewWave is idempotent via stateFile', async () => {
  expect(coreFindingsDisagree(
    { verdict: 'fail', findings: [{ class: 'core', text: 'bug A' }] },
    { verdict: 'pass', findings: [] },
  )).toBe(true);
  expect(coreFindingsDisagree(
    { verdict: 'pass', findings: [{ class: 'edge', text: 'minor style' }] },
    { verdict: 'pass', findings: [] },
  )).toBe(false);

  const root = mkdtempSync(join(tmpdir(), 'grid-review-wave-'));
  try {
    const policy = loadReviewStagePolicy().policy!;
    const io: ReviewIo = { store: fileReviewLedgerStore(join(root, 'hq')), policy, pidAlive: () => true };
    const stateFile = join(root, 'wave.json');
    const prs: ReviewWavePr[] = [
      { pr: 11, head: sha(11), branch: 'f/11', authorMaker: 'codex', authorSessionId: 'maker' },
      { pr: 12, head: sha(12), branch: 'f/12', authorMaker: 'claude', authorSessionId: 'maker' },
    ];
    let calls = 0;
    const ports = {
      now: () => 1_700_000_000_000,
      reviewers: REVIEWERS,
      stateFile,
      currentHead: (pr: number) => prs.find(p => p.pr === pr)!.head,
      runReview: async ({ brain }: { brain: ReviewWaveBrain }) => {
        calls++;
        return { verdict: 'pass' as const, findings: [], sessionId: 'reader', answeredBy: [{ provider: brain.provider, model: brain.model }] };
      },
    };

    const first = await runReviewWave({ batch: 'b-idem', captain: 'CAP', base: sha(1), prs, reviewIo: io }, ports);
    expect(first.ok).toBe(true);
    expect(first.recordedCount).toBe(2);
    const firstCalls = calls;
    expect(firstCalls).toBe(4);

    // Repeating the exact same wave with the same stateFile must not re-run already-settled (pr, head).
    const second = await runReviewWave({ batch: 'b-idem', captain: 'CAP', base: sha(1), prs, reviewIo: io }, ports);
    expect(second.ok).toBe(true);
    expect(second.recordedCount).toBe(2);
    expect(calls).toBe(firstCalls);

    const proj = projectReviewLedger(io.store.read().rows);
    expect(proj.entries.get(reviewSubject(11, sha(11)))?.reviewed).toBe(true);
    expect(proj.entries.get(reviewSubject(12, sha(12)))?.reviewed).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runReviewWave records the catalog-resolved reviewer model on the exact head', async () => {
  const policy = loadReviewStagePolicy().policy!;
  const io: ReviewIo = { store: memoryReviewLedgerStore(), policy, pidAlive: () => true };
  const model = catalogRouteModelId('claude-acp');
  const pr: ReviewWavePr = { pr: 13, head: sha(13), branch: 'f/13', authorMaker: 'codex', authorSessionId: 'maker' };
  const result = await runReviewWave(
    { batch: 'b-catalog-model', captain: 'CAP', base: sha(1), prs: [pr], reviewIo: io },
    {
      now: () => 1_700_000_000_000,
      reviewers: [{ id: 'catalog-claude', provider: 'claude', model }],
      currentHead: () => pr.head,
      runReview: async ({ brain }) => ({ verdict: 'pass', findings: [], sessionId: 'reader', answeredBy: [{ provider: brain.provider, model: brain.model }] }),
    },
  );
  expect(result.ok).toBe(true);
  expect(result.results[0]!.model).toBe(model);
});
