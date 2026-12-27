import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveReviewIo, runReviewLoopTick } from './review-live.js';
import { projectReviewLedger, readLandReview, recordReviewResult, recordReviewRoundDecision, requestReview } from './review.js';
import { loadCard } from '../../loop-agent/card.js';
import { withPolicies } from '../../loop-agent/policy-context.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import type { BodyCtx } from '../../loop-agent/runtime.js';

const now = new Date('2026-12-12T04:00:00.000Z');
const head = (n: number) => n.toString(16).repeat(40);

test('review observation keeps the waiting summary first and reports round metrics', async () => {
  const root = mkdtempSync(join(tmpdir(), 'round-observe-'));
  try {
    const card = loadCard('review-loop');
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), JSON.stringify({ at: now.toISOString(), pr: 101, head: head(1), event: 'decision', cls: 'review-required' }) + '\n');
    const live = liveReviewLoopDeps({ stateRoot: root, card });
    const body = createReviewLoopBody({ stateRoot: root, card }, {
      ...live, freeSlots: () => 0, result: () => null, authorFamilies: () => [],
      repairLanded: undefined, fleetRoom: undefined, currentHeads: undefined, proactiveGreenWaits: () => [],
      p0GreenWaits: () => [], reviewerZeroRouting: undefined, hostRoom: () => null,
      decide: pr => ({ pr, primary: 'terra', reviewer: null, order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      judgeRequests: () => [], trainRequests: () => [], identityKey: () => null, sameIdentity: (pr, a, b) => a === b,
    });
    const observation = await withPolicies(card.policies, async () => body.observe({ now, card } as BodyCtx));
    expect(observation.facts?.[0]).toContain('대기 1');
    expect(observation.facts?.[1]).toBe('Review rounds per PR: p50 unknown · p90 unknown · max unknown · over three 0 · decisions 0');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15_000);

test('tick retries after a partial write and never changes the review guard', () => {
  const root = mkdtempSync(join(tmpdir(), 'round-tick-'));
  try {
    const io = liveReviewIo(root)!;
    for (const pr of [101, 102]) for (let n = 1; n <= 4; n++) {
      expect(recordReviewResult(io, { pr, head: head(n), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
        verdict: 'fail', must: ['core defect'], securityFindings: ['security defect'] }, new Date(now.getTime() + n)).ok).toBe(true);
    }
    expect(recordReviewRoundDecision(io, { pr: 101, head: head(4), actor: 'test', reviewer: 'terra', decision: 'prove', why: 'partial', tickId: 'tick' }, now).ok).toBe(true);
    const result = runReviewLoopTick(root, now, { tickId: 'tick' });
    expect(result.ok && result.decisions.map(d => [d.pr, d.deduped])).toEqual([[101, true], [102, false]]);
    const retry = runReviewLoopTick(root, now, { tickId: 'tick' });
    expect(retry.ok && retry.decisions.map(d => d.deduped)).toEqual([true, true]);
    const read = io.store.read();
    expect(read.ok).toBe(true);
    expect(read.rows.filter(row => row.meta?.roundDecisionTick === 'tick')).toHaveLength(2);
    expect(readLandReview(projectReviewLedger(read.rows), 101, head(4))).toEqual({ verdict: 'fail', securityFindings: ['security defect'] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two processes race the same tick without duplicate or lost decisions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'round-tick-race-'));
  const children: ReturnType<typeof spawn>[] = [];
  try {
    const io = liveReviewIo(root)!;
    for (const pr of [101, 102]) for (let n = 1; n <= 4; n++) {
      expect(recordReviewResult(io, { pr, head: head(n), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
        verdict: 'fail', must: ['core defect'], securityFindings: [] }, new Date(now.getTime() + n)).ok).toBe(true);
    }
    const worker = fileURLToPath(new URL('./review-round-tick-worker.fixture.ts', import.meta.url));
    const run = (id: string) => new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [worker, root, id], { stdio: ['ignore', 'pipe', 'pipe'] });
      children.push(child);
      let output = '';
      child.stdout!.on('data', data => { output += String(data); });
      child.stderr!.on('data', data => { output += String(data); });
      child.on('error', reject);
      child.on('close', code => resolve({ code, output }));
    });
    const pending = [run('a'), run('b')];
    const deadline = Date.now() + 10_000;
    while (!existsSync(join(root, 'ready-a')) || !existsSync(join(root, 'ready-b'))) {
      if (Date.now() > deadline) throw new Error('workers did not start');
      await Bun.sleep(5);
    }
    writeFileSync(join(root, 'start'), 'start');
    const outputs = await Promise.all(pending);
    expect(outputs.map(o => o.code)).toEqual([0, 0]);
    expect(outputs.map(o => JSON.parse(o.output).decisions.length)).toEqual([2, 2]);
    const read = io.store.read();
    expect(read.ok).toBe(true);
    expect(read.rows.filter(row => row.meta?.roundDecisionTick === 'parallel').map(row => row.meta?.pr).sort()).toEqual([101, 102]);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('cap boundary, unknown verdict, and an unreviewed new head fail closed', () => {
  const root = mkdtempSync(join(tmpdir(), 'round-tick-boundary-'));
  try {
    const io = liveReviewIo(root)!;
    for (let n = 1; n <= 3; n++) {
      expect(recordReviewResult(io, { pr: 101, head: head(n), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
        verdict: 'fail', must: ['core defect'] }, new Date(now.getTime() + n)).ok).toBe(true);
    }
    const atCap = runReviewLoopTick(root, now, { tickId: 'cap' });
    expect(atCap.ok).toBe(true);
    if (!atCap.ok) throw new Error(atCap.error);
    expect([atCap.kpi.prs, atCap.kpi.p50, atCap.kpi.p90, atCap.kpi.max]).toEqual([1, 3, 3, 3]);
    expect(atCap.decisions).toEqual([]);
    expect(recordReviewResult(io, { pr: 101, head: head(4), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
      verdict: 'unknown', must: ['core defect'] }, new Date(now.getTime() + 4)).ok).toBe(true);
    expect(runReviewLoopTick(root, now, { tickId: 'unknown' })).toMatchObject({ ok: false, error: 'Review history incomplete for PR 101' });
    expect(recordReviewResult(io, { pr: 101, head: head(4), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
      verdict: 'fail', must: ['core defect'] }, new Date(now.getTime() + 5)).ok).toBe(true);
    expect(requestReview(io, { pr: 101, head: head(5), actor: 'test', via: 'review-loop' }, new Date(now.getTime() + 6)).ok).toBe(true);
    expect(runReviewLoopTick(root, now, { tickId: 'new-head' })).toMatchObject({ ok: false, error: 'Review of the latest head is unavailable for PR 101' });
    const read = io.store.read();
    expect(read.rows.filter(row => row.meta?.roundDecisionTick)).toHaveLength(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a live lock times out without a decision and succeeds after release', () => {
  const root = mkdtempSync(join(tmpdir(), 'round-tick-lock-'));
  try {
    const io = liveReviewIo(root)!;
    for (let n = 1; n <= 4; n++) expect(recordReviewResult(io, {
      pr: 101, head: head(n), actor: 'test', via: 'self-review', reviewer: 'terra', reviewed: true,
      verdict: 'fail', must: ['core defect'],
    }, new Date(now.getTime() + n)).ok).toBe(true);
    const lock = join(root, 'stage-ledger', 'review.lock');
    writeFileSync(lock, String(process.pid));
    expect(runReviewLoopTick(root, now, { tickId: 'lock' })).toMatchObject({ ok: false, error: 'PR 101 decision row failed: review ledger busy' });
    expect(io.store.read().rows.filter(row => row.meta?.roundDecisionTick === 'lock')).toHaveLength(0);
    rmSync(lock);
    expect(runReviewLoopTick(root, now, { tickId: 'lock' })).toMatchObject({ ok: true, decisions: [{ pr: 101, deduped: false }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 10_000);

test('empty and broken ledgers are distinct and a broken line never measures zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'round-tick-'));
  try {
    expect(runReviewLoopTick(root, now)).toMatchObject({ ok: true, kpi: { prs: 0, p50: null, p90: null, max: null } });
    mkdirSync(join(root, 'stage-ledger'), { recursive: true });
    writeFileSync(join(root, 'stage-ledger', 'review.jsonl'), '{broken\n');
    expect(runReviewLoopTick(root, now)).toMatchObject({ ok: false });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
