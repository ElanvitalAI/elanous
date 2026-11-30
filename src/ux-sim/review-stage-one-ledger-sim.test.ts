// SIM — REVIEW-STAGE-ONE-LEDGER (0.4.1 P1 · 대표 11-30 20:3x · 우산 STAGE-LEDGER-1TO1).
// Seeded worlds (seeds 1 · 7 · 42 · 1127 · 2026) × two engines:
//   Engine A = pure in-memory stage-ledger store + in-memory slot port
//   Engine B = real filesystem `<root>/stage-ledger/review.jsonl` + real ReviewSlotLedger + real readTerraReview +
//              real measureReviewActivity + real writeSituation / situationBlock (in isolated temp root).
// Verifies per seed × engine:
//   - 3-PR review flow writes ONE ledger only; land graph, judge, guardian cap/activity, and situation board read identical truth
//   - direct `eln self review` goes through the same ledger & slot door (0 slot bypasses)
//   - legacy paths (`review-results/pr-*.json`, `triage-*.json`) are produced solely as projections of the ledger
//   - all 4 required failure paths: read failure, write failure, concurrent same PR×head, mid-review crash/restart.
// Expected values are literals or counted from the fixture (never product constants).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReviewSlotLedger } from '../agent-substrate/review-runner-guard.js';
import { readTerraReview } from '../cli/land-graph-cli.js';
import { situationBlock, situationFrom } from '../kit/liaison/index.js';
import { writeSituation } from '../kit/liaison/live.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { stageLedgerPath } from '../kit/stage-ledger/index.js';
import {
  assignReview, fileReviewLedgerStore, legacyPrResultPath, legacyTriagePath, loadReviewStagePolicy,
  markReviewConsumed, memoryReviewLedgerStore, projectLegacyReviewResult, projectLegacyTriage, projectReviewLedger,
  readGuardianReviewActivity, readJudgeReview, readLandReview, readReviewQueueSummary, recordReviewResult,
  requestReview, REVIEW_STAGE, runSelfReviewThroughDoor, startReviewRun, type ReviewIo, type ReviewLedgerStore,
  type ReviewSlotPort,
} from '../kit/stage-ledger/review.js';
import { measureReviewActivity } from '../kit/stage-slots/live.js';

const ONE_MINUTE = 60_000;
const REVIEW_FACTS = resourceFacts().review;
const PRIMARY_MODEL = REVIEW_FACTS.primary;
const ALSO_MODEL = REVIEW_FACTS.also?.[0] ?? REVIEW_FACTS.primary;
const FALLBACK_MODEL = REVIEW_FACTS.fallback ?? REVIEW_FACTS.primary;
const T0 = Date.parse('2026-11-30T15:00:00.000Z');
const SEEDS = [1, 7, 42, 1127, 2026] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function freshRoot(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function makeHead(seed: number, salt: number): string {
  const r = lcg(seed * 997 + salt * 31);
  let out = '';
  for (let i = 0; i < 40; i++) out += Math.floor(r() * 16).toString(16);
  return out;
}

interface SimEngine {
  readonly name: 'A' | 'B';
  readonly root: string | null;
  readonly resultsDir: string | null;
  readonly store: ReviewLedgerStore;
  readonly slotPort: ReviewSlotPort;
  readonly activeSlots: () => number;
  readonly alivePids: Set<number>;
  readonly io: ReviewIo;
  nowMs: number;
  injectReadFailure(): void;
  clearReadFailure(): void;
  injectWriteFailure(): void;
  clearWriteFailure(): void;
}

function makeEngineA(slotWidth: number): SimEngine {
  const policy = loadReviewStagePolicy().policy!;
  let readErr: string | null = null;
  let writeErr: string | null = null;
  const store = memoryReviewLedgerStore({ failRead: () => readErr, failWrite: () => writeErr });
  const held = new Map<string, { pr: string; head: string }>();
  let seq = 0;
  const slotPort: ReviewSlotPort = {
    acquire(input) {
      for (const h of held.values()) {
        if (h.pr === input.pr && h.head === input.head.toLowerCase()) return { status: 'already-reviewing' };
      }
      if (held.size >= slotWidth) return { status: 'cap-full' };
      const token = `mem-tok-${++seq}`;
      held.set(token, { pr: input.pr, head: input.head.toLowerCase() });
      return { status: 'acquired', token, slot: `${held.size}.d` };
    },
    release(token) {
      held.delete(token);
    },
  };
  const alivePids = new Set<number>([1001, 1002, 1003, 1004, 1005]);
  const io: ReviewIo = { store, policy, pidAlive: (p) => alivePids.has(p) };
  return {
    name: 'A',
    root: null,
    resultsDir: null,
    store,
    slotPort,
    activeSlots: () => held.size,
    alivePids,
    io,
    nowMs: T0,
    injectReadFailure: () => { readErr = 'injected read fault'; },
    clearReadFailure: () => { readErr = null; },
    injectWriteFailure: () => { writeErr = 'injected write fault'; },
    clearWriteFailure: () => { writeErr = null; },
  };
}

function makeEngineB(seed: number, slotWidth: number): SimEngine {
  const policy = loadReviewStagePolicy().policy!;
  const root = freshRoot(`sim-review-ledger-${seed}-`);
  const resultsDir = join(root, 'review-results');
  const slotRoot = join(root, 'review-acp-slots');
  const capFile = join(root, 'review-cap.txt');
  writeFileSync(capFile, `${slotWidth}\n`, 'utf8');
  const alivePids = new Set<number>([2001, 2002, 2003, 2004, 2005]);
  let nowMs = T0;
  let readErr: string | null = null;
  let writeErr: string | null = null;
  const realStore = fileReviewLedgerStore(root);
  const store: ReviewLedgerStore = {
    read: () => (readErr ? { ok: false, rows: [], error: readErr } : realStore.read()),
    append: (row) => (writeErr ? { ok: false, error: writeErr } : realStore.append(row)),
    withLock: (fn, onBusy) => realStore.withLock(fn, onBusy),
  };
  const slotLedger = new ReviewSlotLedger({
    root: slotRoot,
    capFile,
    now: () => nowMs,
    host: 'sim-b',
    pid: 2001,
    pidAlive: (p) => alivePids.has(p),
  });
  const io: ReviewIo = { store, policy, resultsDir, pidAlive: (p) => alivePids.has(p) };
  const engine: SimEngine = {
    name: 'B',
    root,
    resultsDir,
    store,
    slotPort: {
      acquire: (input) => slotLedger.acquire(input),
      release: (token, outcome) => { slotLedger.release(token, outcome); },
    },
    activeSlots: () => {
      try {
        const { readdirSync } = require('node:fs') as typeof import('node:fs');
        return readdirSync(slotRoot).filter((n) => /^\d+\.d$/u.test(n)).length;
      } catch { return 0; }
    },
    alivePids,
    io,
    get nowMs() { return nowMs; },
    set nowMs(v: number) { nowMs = v; },
    injectReadFailure: () => { readErr = 'injected fs read fault'; },
    clearReadFailure: () => { readErr = null; },
    injectWriteFailure: () => { writeErr = 'injected fs write fault'; },
    clearWriteFailure: () => { writeErr = null; },
  };
  return engine;
}

describe('SIM REVIEW-STAGE-ONE-LEDGER — seeds 1 · 7 · 42 · 1127 · 2026 × engines A (in-memory) · B (real fs + slot + projections)', () => {
  for (const seed of SEEDS) {
    for (const kind of ['A', 'B'] as const) {
      test(`seed ${seed} · engine ${kind} · 3-PR flow: one ledger · 4 unified readers · self-review slot door · legacy projections · 4 failure paths`, async () => {
        const slotWidth = 3;
        const e = kind === 'A' ? makeEngineA(slotWidth) : makeEngineB(seed, slotWidth);
        const policy = loadReviewStagePolicy().policy!;
        const pr1 = 41000 + seed * 10 + 1;
        const pr2 = 41000 + seed * 10 + 2;
        const pr3 = 41000 + seed * 10 + 3;
        const h1 = makeHead(seed, 1);
        const h2 = makeHead(seed, 2);
        const h3 = makeHead(seed, 3);
        const pidBase = kind === 'A' ? 1000 : 2000;

        // ── 1. PR1 (review-loop → PASS) & PR2 (review-loop → non-security FAIL triaged clear) ────────────
        expect(requestReview(e.io, { pr: pr1, head: h1, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(e.nowMs)).ok).toBe(true);
        expect(requestReview(e.io, { pr: pr2, head: h2, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(e.nowMs)).ok).toBe(true);

        const s1 = e.slotPort.acquire({ pr: String(pr1), head: h1, seat: 'REVIEW-LOOP', engine: 'terra' });
        const s2 = e.slotPort.acquire({ pr: String(pr2), head: h2, seat: 'REVIEW-LOOP', engine: 'claude-acp' });
        expect([s1.status, s2.status]).toEqual(['acquired', 'acquired']);
        const tok1 = s1.status === 'acquired' && s1.token ? s1.token : null;
        const tok2 = s2.status === 'acquired' && s2.token ? s2.token : null;

        e.nowMs += ONE_MINUTE;
        expect(assignReview(e.io, { pr: pr1, head: h1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', engine: 'terra', slotToken: tok1, attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);
        expect(startReviewRun(e.io, { pr: pr1, head: h1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', engine: 'terra', slotToken: tok1, pid: pidBase + 1, attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);
        expect(assignReview(e.io, { pr: pr2, head: h2, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', engine: 'claude-acp', slotToken: tok2, attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);
        expect(startReviewRun(e.io, { pr: pr2, head: h2, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', engine: 'claude-acp', slotToken: tok2, pid: pidBase + 2, attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);

        // Failure path 3 (concurrent same PR×head): another caller tries to assign PR1@h1 while running → refused!
        const dup = assignReview(e.io, { pr: pr1, head: h1, actor: 'HAND-02', via: 'self-review', reviewer: 'grok', slotToken: 'dup-tok' }, new Date(e.nowMs + ONE_MINUTE));
        expect(dup.ok).toBe(false);
        expect(dup.ok === false && dup.reason).toContain('already-reviewing');

        // Mid-flight: all readers agree 2 inflight/running, 0 waiting.
        const mid = projectReviewLedger(e.store.read().rows);
        expect(readGuardianReviewActivity(mid, T0 - ONE_MINUTE, e.nowMs + ONE_MINUTE, { pidAlive: (p) => e.alivePids.has(p) })).toEqual({ waiting: 0, inflight: 2, done: 0, overload: 0 });
        expect(readReviewQueueSummary(mid, { nowMs: e.nowMs + ONE_MINUTE, cap: slotWidth, pidAlive: (p) => e.alivePids.has(p) })).toEqual({ waiting: 0, running: 2, done: 0, cleared: 0, blocked: 0, cap: slotWidth });
        if (e.root) {
          expect(measureReviewActivity(T0 - ONE_MINUTE, { stateRoot: e.root, nowMs: e.nowMs + ONE_MINUTE, pidAlive: (p) => e.alivePids.has(p) })).toEqual({ waiting: 0, inflight: 2, done: 0, overload: 0 });
        }

        // Complete PR1 (PASS) and PR2 (non-security FAIL triaged clear), release their slots.
        e.nowMs += 3 * ONE_MINUTE;
        expect(recordReviewResult(e.io, {
          pr: pr1, head: h1, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL,
          reviewed: true, verdict: 'pass', disposition: 'clear', securityFindings: [], must: [], edge: [],
        }, new Date(e.nowMs)).ok).toBe(true);
        if (tok1) e.slotPort.release(tok1, { verdict: 'pass' });

        expect(recordReviewResult(e.io, {
          pr: pr2, head: h2, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'claude-acp', model: ALSO_MODEL,
          reviewed: true, verdict: 'fail', disposition: 'clear',
          securityFindings: [], must: [], edge: ['edge-fu-sim'], rejected: [{ text: 'non-security nit', why: 'over-strict' }],
        }, new Date(e.nowMs)).ok).toBe(true);
        if (tok2) e.slotPort.release(tok2, { verdict: 'fail', disposition: 'clear' });

        // ── 2. PR3: mid-review crash/restart (Failure path 4) → recovered through direct `self review` door ──
        e.nowMs += ONE_MINUTE;
        expect(requestReview(e.io, { pr: pr3, head: h3, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(e.nowMs)).ok).toBe(true);
        expect(assignReview(e.io, { pr: pr3, head: h3, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 'crashed-tok', attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);
        expect(startReviewRun(e.io, { pr: pr3, head: h3, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', slotToken: 'crashed-tok', pid: pidBase + 3, attempt: 1 }, new Date(e.nowMs)).ok).toBe(true);
        // Simulate crash: kill PID pidBase+3!
        e.alivePids.delete(pidBase + 3);
        const afterCrash = projectReviewLedger(e.store.read().rows);
        expect(readGuardianReviewActivity(afterCrash, T0 - ONE_MINUTE, e.nowMs + ONE_MINUTE, { pidAlive: (p) => e.alivePids.has(p) })).toEqual({ waiting: 1, inflight: 0, done: 2, overload: 0 });

        // Direct `eln self review` door picks up PR3@h3 through slot + ONE ledger with live PID pidBase+4.
        e.nowMs += 2 * ONE_MINUTE;
        const directRes = await runSelfReviewThroughDoor(e.io, e.slotPort, {
          pr: pr3, head: h3, actor: 'HAND-AGY-2', reviewer: 'grok', engine: 'grok', model: FALLBACK_MODEL, pid: pidBase + 4,
        }, () => ({
          reviewed: true,
          verdict: 'fail',
          disposition: 'author-card',
          securityFindings: ['auth-bypass:missing-check'],
          must: ['auth-bypass:missing-check'],
        }), () => new Date(e.nowMs));
        expect(directRes.ok).toBe(true);
        expect(directRes.slotUsed).toBe(true);
        expect(e.activeSlots()).toBe(0);

        // Consume PR1 & PR2 by land + judge.
        e.nowMs += ONE_MINUTE;
        expect(markReviewConsumed(e.io, { pr: pr1, head: h1, consumer: 'land', actor: 'TRAIN-MANAGER' }, new Date(e.nowMs)).ok).toBe(true);
        expect(markReviewConsumed(e.io, { pr: pr1, head: h1, consumer: 'judge', actor: 'JUDGE-BUTLER' }, new Date(e.nowMs)).ok).toBe(true);
        expect(markReviewConsumed(e.io, { pr: pr2, head: h2, consumer: 'land', actor: 'TRAIN-MANAGER' }, new Date(e.nowMs)).ok).toBe(true);

        // ── 3. Verify ALL 4 readers & legacy projections agree 100% ──────────────────────────────────────
        const finalRead = e.store.read();
        expect(finalRead.ok).toBe(true);
        const proj = projectReviewLedger(finalRead.rows);
        expect(proj.list.length).toBe(3);

        // Reader 1: Land graph.
        expect(readLandReview(proj, pr1, h1)).toEqual({ verdict: 'pass', securityFindings: [] });
        expect(readLandReview(proj, pr2, h2)).toEqual({ verdict: 'warn', securityFindings: [] });
        expect(readLandReview(proj, pr3, h3)).toEqual({ verdict: 'fail', securityFindings: ['auth-bypass:missing-check'] });

        // Reader 2: Judge butler.
        expect(readJudgeReview(proj, pr1, h1)?.disposition).toBe('clear');
        expect(readJudgeReview(proj, pr1, h1)?.consumedBy).toEqual(['judge', 'land']);
        expect(readJudgeReview(proj, pr2, h2)?.disposition).toBe('clear');
        expect(readJudgeReview(proj, pr2, h2)?.edge).toEqual(['edge-fu-sim']);
        expect(readJudgeReview(proj, pr3, h3)?.disposition).toBe('author-card');
        expect(readJudgeReview(proj, pr3, h3)?.must).toEqual(['auth-bypass:missing-check']);

        // Reader 3: Guardian stage-slots.
        expect(readGuardianReviewActivity(proj, T0 - ONE_MINUTE, e.nowMs + ONE_MINUTE)).toEqual({ waiting: 0, inflight: 0, done: 3, overload: 0 });

        // Reader 4: Situation board (`SITUATION-REVIEW-QUEUE`).
        const summary = readReviewQueueSummary(proj, { nowMs: e.nowMs + ONE_MINUTE, cap: slotWidth });
        expect(summary).toEqual({ waiting: 0, running: 0, done: 3, cleared: 2, blocked: 1, cap: slotWidth });

        // Legacy projections (both pure Engine A projection objects and Engine B real files + live consumers).
        expect(projectLegacyReviewResult(proj.entries.get(`${pr1}@${h1}`)!).projectedFrom).toBe('stage-ledger/review');
        expect(projectLegacyTriage(proj.entries.get(`${pr2}@${h2}`)!)?.verdict).toBe('clear');
        expect(projectLegacyTriage(proj.entries.get(`${pr1}@${h1}`)!)).toBeNull();

        if (e.root && e.resultsDir) {
          // Real ledger file is the ONE store written; legacy files are projections.
          expect(existsSync(stageLedgerPath(e.root, REVIEW_STAGE))).toBe(true);
          expect(existsSync(legacyPrResultPath(e.resultsDir, pr1, h1, policy))).toBe(true);
          expect(existsSync(legacyPrResultPath(e.resultsDir, pr2, h2, policy))).toBe(true);
          expect(existsSync(legacyTriagePath(e.resultsDir, pr2, h2, policy))).toBe(true);
          expect(existsSync(legacyPrResultPath(e.resultsDir, pr3, h3, policy))).toBe(true);
          expect(readTerraReview(e.resultsDir, pr1, h1)).toEqual({ verdict: 'pass', securityFindings: [] });
          expect(readTerraReview(e.resultsDir, pr2, h2)).toEqual({ verdict: 'warn', securityFindings: [] });
          expect(readTerraReview(e.resultsDir, pr3, h3)).toEqual({ verdict: 'fail', securityFindings: ['auth-bypass:missing-check'] });
          expect(measureReviewActivity(T0 - ONE_MINUTE, { stateRoot: e.root, nowMs: e.nowMs + ONE_MINUTE })).toEqual({ waiting: 0, inflight: 0, done: 3, overload: 0 });

          // Real situation.json written by kit/liaison/live.ts carries the exact same reviewQueue!
          const sitDir = join(e.root, 'snapshots');
          mkdirSync(sitDir, { recursive: true });
          const tp = {
            now: new Date(e.nowMs).toISOString(),
            targets: { landsPerH: 20, greensPerH: 10 },
            landsLastHour: 12,
            greensLastHour: 8,
            land: { readyToLand: 3, slots: 3 },
            hands: { free: [], holdingIdle: [] },
            frozen: [],
            readyCells: 25,
            awaitingPregate: [],
          };
          const writtenSit = writeSituation(e.root, tp, sitDir, { reviewCap: () => slotWidth });
          expect(writtenSit?.reviewWaiting).toBe(0);
          expect(writtenSit?.reviewSlots).toBe(slotWidth);
          expect(writtenSit?.reviewQueue).toEqual({ waiting: 0, running: 0, done: 3, cleared: 2, blocked: 1, cap: slotWidth });
          expect(situationBlock(sitDir, null)).toContain('리뷰 큐 대기 0 · 진행 0/3 · 완료 3(통과 2·필수 1)');
          expect(situationFrom(tp).landsPerH).toBe(12);
        }

        // ── 4. Failure paths 1 & 2: injected read failure & injected write failure ─────────────────────────
        e.injectReadFailure();
        const failedRead = e.store.read();
        expect(failedRead.ok).toBe(false);
        expect(Boolean(failedRead.error)).toBe(true);
        e.clearReadFailure();

        const prFail = 41000 + seed * 10 + 9;
        const hFail = makeHead(seed, 9);
        e.injectWriteFailure();
        const failedWrite = recordReviewResult(e.io, {
          pr: prFail, head: hFail, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', model: PRIMARY_MODEL,
          reviewed: true, verdict: 'pass', securityFindings: [],
        }, new Date(e.nowMs + 2 * ONE_MINUTE));
        expect(failedWrite.ok).toBe(false);
        if (e.resultsDir) {
          expect(existsSync(legacyPrResultPath(e.resultsDir, prFail, hFail, policy))).toBe(false);
          expect(readFileSync(stageLedgerPath(e.root!, REVIEW_STAGE), 'utf8')).not.toContain(hFail);
        }
        e.clearWriteFailure();
      });
    }
  }
});
