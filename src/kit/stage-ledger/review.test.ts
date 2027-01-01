// REVIEW-STAGE-ONE-LEDGER — unit tests for graphs/policies/stage-ledger/review.yaml, the ONE review stage ledger,
// all four read projections (land · judge · guardian · situation), legacy file projections, self-review slot door,
// and all four required failure paths. Expected values are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReviewSlotLedger } from '../../agent-substrate/review-runner-guard.js';
import { readTerraReview } from '../../cli/land-graph-cli.js';
import { resourceFacts } from '../resource-facts/facts.js';
import { stageLedgerPath } from './index.js';
import {
  assignReview, fileReviewLedgerStore, legacyPrResultPath, legacyTriagePath, loadReviewStagePolicy,
  markReviewConsumed, memoryReviewLedgerStore, parseReviewStagePolicy, projectReviewLedger, readGuardianReviewActivity,
  readJudgeReview, readLandReview, readReviewQueueSummary, recordReviewResult, requestReview, REVIEW_STAGE,
  reviewQueueLine, runSelfReviewThroughDoor, startReviewRun, type ReviewIo,
} from './review.js';

const ONE_MINUTE = 60_000;
const REVIEW_FACTS = resourceFacts().review;
const PRIMARY_MODEL = REVIEW_FACTS.primary;
const ALSO_MODEL = REVIEW_FACTS.also?.[0] ?? REVIEW_FACTS.primary;
const T0 = Date.parse('2026-11-30T15:00:00.000Z');
const H1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const H2 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

describe('REVIEW-STAGE-ONE-LEDGER policy & lifecycle', () => {
  test('train can request one rereview of an unknown-count FAIL without duplicating its request', () => {
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy!, unknownCountReread: 1 };
    const args = { pr: 709, head: H1, actor: 'TRAIN', via: 'land-train' as const };
    expect(requestReview(io, args, new Date(T0)).ok).toBe(true);
    expect(recordReviewResult(io, { ...args, reviewer: 'terra', reviewed: true, verdict: 'fail', must: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'], securityFindings: [] }, new Date(T0 + ONE_MINUTE)).ok).toBe(true);
    const first = requestReview(io, args, new Date(T0 + 2 * ONE_MINUTE));
    expect(first.ok && first.deduped).not.toBe(true);
    const again = requestReview(io, args, new Date(T0 + 3 * ONE_MINUTE));
    expect(again.ok && again.deduped).toBe(true);
    expect(recordReviewResult(io, { ...args, reviewer: 'terra', reviewed: true, verdict: 'fail', must: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'], securityFindings: [] }, new Date(T0 + 4 * ONE_MINUTE)).ok).toBe(true);
    const third = requestReview(io, args, new Date(T0 + 5 * ONE_MINUTE));
    expect(third.ok && third.deduped).toBe(true);
  });
  test('shipped zero deduplicates an unknown-count FAIL', () => {
    const io: ReviewIo = { store: memoryReviewLedgerStore(), policy: loadReviewStagePolicy().policy!, unknownCountReread: 0 };
    const args = { pr: 711, head: H1, actor: 'TRAIN', via: 'land-train' as const };
    requestReview(io, args, new Date(T0));
    recordReviewResult(io, { ...args, reviewer: 'terra', reviewed: true, verdict: 'fail', must: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'] }, new Date(T0 + ONE_MINUTE));
    const next = requestReview(io, args, new Date(T0 + 2 * ONE_MINUTE));
    expect(next.ok && next.deduped).toBe(true);
  });
  test('train can request a rereview when a FAIL has no measured findings', () => {
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy!, unknownCountReread: 1 };
    const args = { pr: 710, head: H1, actor: 'TRAIN', via: 'land-train' as const };
    expect(requestReview(io, args, new Date(T0)).ok).toBe(true);
    expect(recordReviewResult(io, { ...args, reviewer: 'terra', reviewed: true, verdict: 'fail' }, new Date(T0 + ONE_MINUTE)).ok).toBe(true);
    const next = requestReview(io, args, new Date(T0 + 2 * ONE_MINUTE));
    expect(next.ok && next.deduped).not.toBe(true);
  });

  test('auto-waives non-security FAIL mustFix while keeping security-4 blocking', () => {
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy! };
    for (const [pr, scope, must, securityFindings] of [
      [701, undefined, ['must fix'], []],
      [702, 'security-4', ['must fix'], []],
      [703, undefined, ['must fix'], ['auth bypass']],
      [704, 'security-4', [], []],
    ] as const) {
      expect(requestReview(io, { pr, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', scope }).ok).toBe(true);
      expect(recordReviewResult(io, { pr, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL, reviewed: true, verdict: 'fail', must, securityFindings }).ok).toBe(true);
    }
    expect(requestReview(io, { pr: 705, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', scope: 'security-4' }).ok).toBe(true);
    expect(recordReviewResult(io, { pr: 705, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL, reviewed: true, verdict: 'other', disposition: 'clear', must: [], securityFindings: [] }).ok).toBe(true);
    const projection = projectReviewLedger(store.read().rows);
    expect(readLandReview(projection, 705, H1)).toEqual({ verdict: 'warn', securityFindings: [] });
    expect(readLandReview(projection, 701, H1)).toEqual({ verdict: 'warn', securityFindings: [] });
    expect(readLandReview(projection, 702, H1)).toEqual({ verdict: 'fail', securityFindings: [], mustFix: ['must fix'] });
    expect(readLandReview(projection, 703, H1)).toEqual({ verdict: 'fail', securityFindings: ['auth bypass'] });
    expect(readLandReview(projection, 704, H1)).toEqual({ verdict: 'fail', securityFindings: [] });
    expect(readJudgeReview(projection, 701, H1)).toMatchObject({ verdict: 'fail', disposition: 'author-card', must: ['must fix'], securityFindings: [] });
    expect(readJudgeReview(projection, 702, H1)).toMatchObject({ verdict: 'fail', disposition: 'author-card', must: ['must fix'], securityFindings: [] });
  });

  test('records an incomplete reviewer execution as a lost failed result with its reason', () => {
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy: loadReviewStagePolicy().policy! };
    expect(requestReview(io, { pr: 706, head: H1, actor: 'SELF-REVIEW', via: 'self-review' }, new Date(T0)).ok).toBe(true);
    expect(assignReview(io, { pr: 706, head: H1, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'claude-acp', engine: 'claude', slotToken: 'tok-706' }, new Date(T0 + ONE_MINUTE)).ok).toBe(true);
    expect(startReviewRun(io, { pr: 706, head: H1, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'claude-acp', engine: 'claude', slotToken: 'tok-706', pid: 4706 }, new Date(T0 + 2 * ONE_MINUTE)).ok).toBe(true);
    const transition = recordReviewResult(io, {
      pr: 706, head: H1, actor: 'SELF-REVIEW', via: 'self-review', reviewer: 'claude-acp',
      reviewed: false, verdict: null, failed: true, failureReason: 'reviewer-bin-missing',
    }, new Date(T0 + 3 * ONE_MINUTE));
    expect(transition.ok).toBe(true);
    expect(transition.ok && transition.entry).toMatchObject({ state: 'result', reviewed: false, failed: true, failureReason: 'reviewer-bin-missing' });
  });

  test('loads shipped graphs/policies/stage-ledger/review.yaml and rejects invalid policy docs', () => {
    const loaded = loadReviewStagePolicy();
    expect(loaded.errors).toEqual([]);
    expect(loaded.policy).not.toBeNull();
    const p = loaded.policy!;
    expect([p.stage, p.owner, p.door]).toEqual(['review', 'REVIEW-LOOP', 'REVIEW-LOOP']);
    expect(p.states).toEqual(['requested', 'assigned', 'running', 'result', 'consumed']);
    expect([p.slot.requiredPaths, p.slot.staleMin]).toEqual([['review-loop', 'self-review'], 15]);
    expect([p.projections.reviewResultsDir, p.projections.prPrefix, p.projections.triagePrefix]).toEqual(['review-results', 'pr-', 'triage-']);

    const bad = parseReviewStagePolicy({ version: 1, stage: 'review', owner: 'REVIEW-LOOP', door: 'OTHER', paths: [{ id: 'other' }] });
    expect(bad.policy).toBeNull();
    expect(bad.errors.some((e) => e.includes('must be the owner'))).toBe(true);
  });

  test('one ledger drives all four readers + legacy review-results & triage projections identically', () => {
    const root = tempDir('review-ledger-unit-');
    const resultsDir = join(root, 'review-results');
    const policy = loadReviewStagePolicy().policy!;
    const store = fileReviewLedgerStore(root);
    const io: ReviewIo = { store, policy, resultsDir, pidAlive: () => true };

    // PR 501: non-security FAIL triaged clear (projects both pr-*.json and triage-*.json).
    expect(requestReview(io, { pr: 501, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(T0)).ok).toBe(true);
    expect(assignReview(io, { pr: 501, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', engine: 'terra', slotToken: 'tok-1' }, new Date(T0 + ONE_MINUTE)).ok).toBe(true);
    expect(startReviewRun(io, { pr: 501, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', engine: 'terra', slotToken: 'tok-1', pid: 4001 }, new Date(T0 + 2 * ONE_MINUTE)).ok).toBe(true);

    // Mid-flight check: guardian and situation board both see 1 inflight/running, 0 waiting.
    const reviewWidth = 3;
    const midProj = projectReviewLedger(store.read().rows);
    expect(readGuardianReviewActivity(midProj, T0 - ONE_MINUTE, T0 + 3 * ONE_MINUTE)).toEqual({ waiting: 0, inflight: 1, done: 0, overload: 0, waitMinutes: [] });
    const midQueue = readReviewQueueSummary(midProj, { nowMs: T0 + 3 * ONE_MINUTE, cap: reviewWidth });
    expect([midQueue.waiting, midQueue.running, midQueue.done, midQueue.cleared, midQueue.blocked, midQueue.cap]).toEqual([0, 1, 0, 0, 0, 3]);

    // Result: non-security FAIL triaged clear (with rejected + edge items).
    const res = recordReviewResult(io, {
      pr: 501, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL,
      reviewed: true, verdict: 'fail', disposition: 'clear',
      must: [], edge: ['edge-fu-1'], rejected: [{ text: 'style nit', why: 'over-strict' }], securityFindings: [],
    }, new Date(T0 + 5 * ONE_MINUTE));
    expect(res.ok).toBe(true);

    // Mark consumed by both land and judge.
    expect(markReviewConsumed(io, { pr: 501, head: H1, consumer: 'land', actor: 'TRAIN-MANAGER' }, new Date(T0 + 6 * ONE_MINUTE)).ok).toBe(true);
    expect(markReviewConsumed(io, { pr: 501, head: H1, consumer: 'judge', actor: 'JUDGE-BUTLER' }, new Date(T0 + 7 * ONE_MINUTE)).ok).toBe(true);

    const finalRead = store.read();
    expect(finalRead.ok).toBe(true);
    const proj = projectReviewLedger(finalRead.rows);

    // Reader 1: Land graph (both pure reader and live readTerraReview match).
    expect(readLandReview(proj, 501, H1)).toEqual({ verdict: 'warn', securityFindings: [] });
    expect(readTerraReview(resultsDir, 501, H1)).toEqual({ verdict: 'warn', securityFindings: [] });

    // Reader 2: Judge butler.
    const judge = readJudgeReview(proj, 501, H1);
    expect(judge).toMatchObject({
      pr: 501, head: H1, state: 'consumed', reviewer: 'terra', verdict: 'fail', disposition: 'clear',
      must: [], edge: ['edge-fu-1'], securityFindings: [], consumedBy: ['judge', 'land'],
    });

    // Reader 3: Guardian stage-slots.
    expect(readGuardianReviewActivity(proj, T0 - ONE_MINUTE, T0 + 8 * ONE_MINUTE)).toEqual({ waiting: 0, inflight: 0, done: 1, overload: 0, waitMinutes: [] });

    // Reader 4: Situation board (SITUATION-REVIEW-QUEUE).
    const queue = readReviewQueueSummary(proj, { nowMs: T0 + 8 * ONE_MINUTE, cap: reviewWidth });
    expect([queue.waiting, queue.running, queue.done, queue.cleared, queue.blocked, queue.cap]).toEqual([0, 0, 1, 1, 0, 3]);
    expect(reviewQueueLine(queue)).toBe('리뷰 큐 대기 0 · 진행 0/3 · 완료 1(통과 1·필수 0)');

    // Legacy files are projections tagged with projectedFrom and matching ledgerId.
    const prFile = legacyPrResultPath(resultsDir, 501, H1, policy);
    const triageFile = legacyTriagePath(resultsDir, 501, H1, policy);
    expect([existsSync(prFile), existsSync(triageFile)]).toEqual([true, true]);
    const prJson = JSON.parse(readFileSync(prFile, 'utf8')) as Record<string, unknown>;
    const triageJson = JSON.parse(readFileSync(triageFile, 'utf8')) as Record<string, unknown>;
    expect(prJson.projectedFrom).toBe('stage-ledger/review');
    expect(triageJson.projectedFrom).toBe('stage-ledger/review');
    expect(prJson.headCommit).toBe(H1);
    expect(triageJson.verdict).toBe('clear');
  });

  test('direct self review door enforces ReviewSlotLedger (acquires, blocks cap-full, releases) and writes ONE ledger', async () => {
    const root = tempDir('review-door-slot-');
    const slotRoot = join(root, 'review-acp-slots');
    const resultsDir = join(root, 'review-results');
    const policy = loadReviewStagePolicy().policy!;
    const store = fileReviewLedgerStore(root);
    const io: ReviewIo = { store, policy, resultsDir, pidAlive: () => true };

    let clockMs = T0;
    const slotLedger = new ReviewSlotLedger({ root: slotRoot, capOverride: () => 1, now: () => clockMs, host: 'sim-host', pid: 5001, pidAlive: () => true }); // 출처: #43694 single-slot contention fixture
    let sawSlotOccupied = false;

    const r = await runSelfReviewThroughDoor(io, slotLedger, {
      pr: 601, head: H1, actor: 'HAND-AGY-2', reviewer: PRIMARY_MODEL, engine: 'terra', model: PRIMARY_MODEL, pid: 5001,
    }, () => {
      // While inside work(), a second concurrent PR hits cap-full on the real ReviewSlotLedger!
      const blocked = slotLedger.acquire({ pr: '602', head: H2, seat: 'HAND-AGY-3', engine: 'terra' });
      sawSlotOccupied = blocked.status === 'cap-full';
      return { reviewed: true, verdict: 'pass', securityFindings: [] };
    }, () => new Date(clockMs));

    expect(r.ok).toBe(true);
    expect(r.slotUsed).toBe(true);
    expect(sawSlotOccupied).toBe(true);
    // After release, slot 1 is free again.
    clockMs += ONE_MINUTE;
    const next = slotLedger.acquire({ pr: '602', head: H2, seat: 'HAND-AGY-3', engine: 'terra' });
    expect(next.status).toBe('acquired');
    if (next.status === 'acquired') slotLedger.release(next.token, { done: true });

    const proj = projectReviewLedger(store.read().rows);
    expect(readLandReview(proj, 601, H1)).toEqual({ verdict: 'pass', securityFindings: [] });
  });
});

describe('REVIEW-STAGE-ONE-LEDGER required failure paths', () => {
  test('a rotation loses neither an open request nor a finished review', () => {
    const root = tempDir('review-rotated-');
    const path = stageLedgerPath(root, REVIEW_STAGE);
    const io: ReviewIo = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
    const passed = (pr: number) => recordReviewResult(io, { pr, head: H1, actor: 'OP', via: 'self-review', reviewer: 'terra', model: PRIMARY_MODEL, reviewed: true, verdict: 'pass', securityFindings: [] });
    expect(requestReview(io, { pr: 801, head: H1, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'core' }).ok).toBe(true);
    expect(passed(802).ok).toBe(true);
    renameSync(path, `${path}.1`);
    expect(passed(803).ok).toBe(true);
    const after = projectReviewLedger(fileReviewLedgerStore(root).read().rows);
    expect(after.list.map(e => [e.pr, e.state]).sort()).toEqual([[801, 'requested'], [802, 'result'], [803, 'result']]);
    expect(readLandReview(after, 802, H1)?.verdict).toBe('pass');
    // One more rotation: the file that was live is read in the place of the older one.
    renameSync(`${path}.1`, `${path}.2`); renameSync(path, `${path}.1`);
    expect(projectReviewLedger(fileReviewLedgerStore(root).read().rows).list.map(e => e.pr)).toEqual([803]);
    writeFileSync(`${path}.1`, '{"torn');
    expect(fileReviewLedgerStore(root).read().ok).toBe(false);
  });

  test('a rotation during the read starts it over · two are survived, the third is a failed read · an unreadable rotated file is one too', () => {
    const root = tempDir('review-rotating-');
    const path = stageLedgerPath(root, REVIEW_STAGE);
    const io: ReviewIo = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
    const ask = (pr: number) => expect(requestReview(io, { pr, head: H1, actor: 'JUDGE-BUTLER', via: 'judge', scope: 'core' }).ok).toBe(true);
    const readWhileRotating = (times: number) => {
      let reads = 0;
      const got = fileReviewLedgerStore(root, { afterLiveRead: () => { if (reads++ < times) { renameSync(path, `${path}.1`); ask(900 + reads); } } }).read();
      return { got, reads };
    };
    ask(811);
    const twice = readWhileRotating(2);
    expect(twice.reads).toBe(3);
    expect(projectReviewLedger(twice.got.rows).list.map(e => e.pr).sort()).toEqual([901, 902]);
    const thrice = readWhileRotating(3);
    expect(thrice.reads).toBe(3);
    expect(thrice.got).toMatchObject({ ok: false, rows: [], error: expect.stringContaining('rotated three times') });
    rmSync(`${path}.1`);
    symlinkSync(`${path}.1`, `${path}.1`);
    expect(fileReviewLedgerStore(root).read()).toMatchObject({ ok: false, rows: [], error: expect.stringContaining('ELOOP') });
  });

  test('failure path 1: ledger read failure (corrupt JSON & unreadable path) is explicitly observed', () => {
    const root = tempDir('review-read-fail-');
    const ledgerPath = stageLedgerPath(root, REVIEW_STAGE);
    mkdirSync(join(root, 'stage-ledger'), { recursive: true });
    writeFileSync(ledgerPath, '{"not-valid-json\n', 'utf8');
    const corrupt = fileReviewLedgerStore(root).read();
    expect(corrupt.ok).toBe(false);
    expect(corrupt.error).toContain('corrupt JSON');

    const root2 = tempDir('review-read-dir-');
    mkdirSync(stageLedgerPath(root2, REVIEW_STAGE), { recursive: true }); // directory where file expected
    const unreadable = fileReviewLedgerStore(root2).read();
    expect(unreadable.ok).toBe(false);
    expect(unreadable.error).toContain('unreadable');
  });

  test('failure path 2: ledger write failure is refused and never recorded as success or projected', () => {
    const root = tempDir('review-write-fail-');
    const resultsDir = join(root, 'review-results');
    const policy = loadReviewStagePolicy().policy!;
    const store = memoryReviewLedgerStore({ failWrite: () => 'disk full (injected)' });
    const io: ReviewIo = { store, policy, resultsDir };

    const res = recordReviewResult(io, {
      pr: 701, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL,
      reviewed: true, verdict: 'pass', securityFindings: [],
    }, new Date(T0));
    expect(res.ok).toBe(false);
    expect(res.ok === false && res.reason).toContain('disk full');
    expect(store.rows.length).toBe(0);
    expect(existsSync(legacyPrResultPath(resultsDir, 701, H1, policy))).toBe(false);
  });

  test('failure path 3: concurrent review on same PR×head is rejected without conflicting state', () => {
    const policy = loadReviewStagePolicy().policy!;
    const store = memoryReviewLedgerStore();
    const io: ReviewIo = { store, policy, pidAlive: () => true };

    expect(requestReview(io, { pr: 801, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(T0)).ok).toBe(true);
    const first = assignReview(io, { pr: 801, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 'tok-a' }, new Date(T0 + ONE_MINUTE));
    const second = assignReview(io, { pr: 801, head: H1, actor: 'HAND-01', via: 'self-review', reviewer: 'claude-acp', slotToken: 'tok-b' }, new Date(T0 + 2 * ONE_MINUTE));
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    expect(second.ok === false && second.reason).toContain('already-reviewing');

    const proj = projectReviewLedger(store.read().rows);
    expect(readJudgeReview(proj, 801, H1)?.reviewer).toBe('terra');
    expect(readGuardianReviewActivity(proj, T0 - ONE_MINUTE, T0 + 3 * ONE_MINUTE).inflight).toBe(1);
    expect(readReviewQueueSummary(proj, { nowMs: T0 + 3 * ONE_MINUTE }).running).toBe(1);
  });

  test('failure path 4: crash/restart mid-review reclaims dead PID and converges all readers to one result', () => {
    const policy = loadReviewStagePolicy().policy!;
    const store = memoryReviewLedgerStore();
    const alivePids = new Set<number>([9001]);
    const io: ReviewIo = { store, policy, pidAlive: (pid) => alivePids.has(pid) };

    expect(requestReview(io, { pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(T0)).ok).toBe(true);
    expect(assignReview(io, { pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 'tok-1', attempt: 1 }, new Date(T0 + ONE_MINUTE)).ok).toBe(true);
    expect(startReviewRun(io, { pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 'tok-1', pid: 9001, attempt: 1 }, new Date(T0 + 2 * ONE_MINUTE)).ok).toBe(true);

    // Mid-review crash: PID 9001 dies → guardian & situation board immediately see it as waiting (0 inflight).
    alivePids.delete(9001);
    const crashedProj = projectReviewLedger(store.read().rows);
    expect(readGuardianReviewActivity(crashedProj, T0 - ONE_MINUTE, T0 + 3 * ONE_MINUTE, { pidAlive: (p) => alivePids.has(p) })).toEqual({ waiting: 1, inflight: 0, done: 0, overload: 0, waitMinutes: [3] });
    expect(readReviewQueueSummary(crashedProj, { nowMs: T0 + 3 * ONE_MINUTE, pidAlive: (p) => alivePids.has(p) }).waiting).toBe(1);

    // Restarted review loop re-assigns with new PID 9002 and finishes.
    alivePids.add(9002);
    expect(assignReview(io, { pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', slotToken: 'tok-2', attempt: 2 }, new Date(T0 + 4 * ONE_MINUTE)).ok).toBe(true);
    expect(startReviewRun(io, { pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', slotToken: 'tok-2', pid: 9002, attempt: 2 }, new Date(T0 + 5 * ONE_MINUTE)).ok).toBe(true);
    expect(recordReviewResult(io, {
      pr: 901, head: H1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', model: ALSO_MODEL,
      reviewed: true, verdict: 'pass', securityFindings: [],
    }, new Date(T0 + 6 * ONE_MINUTE)).ok).toBe(true);

    const doneProj = projectReviewLedger(store.read().rows);
    expect(readLandReview(doneProj, 901, H1)).toEqual({ verdict: 'pass', securityFindings: [] });
    expect(readJudgeReview(doneProj, 901, H1)?.reviewer).toBe('claude-acp');
    expect(readJudgeReview(doneProj, 901, H1)?.attempt).toBe(2);
    expect(readGuardianReviewActivity(doneProj, T0 - ONE_MINUTE, T0 + 7 * ONE_MINUTE)).toEqual({ waiting: 0, inflight: 0, done: 1, overload: 0, waitMinutes: [] });
    expect(readReviewQueueSummary(doneProj, { nowMs: T0 + 7 * ONE_MINUTE })).toEqual({ waiting: 0, running: 0, done: 1, cleared: 1, blocked: 0, cap: null });
  });
});
