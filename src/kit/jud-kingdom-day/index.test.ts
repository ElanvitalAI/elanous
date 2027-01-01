// JUD-LOOP-KINGDOM (0.4.2 P0) unit + failure-path verification:
//   - Full 1-day test-universe execution (JUD tabs 0 · 20 green signed · 3 security-4 independent reviews · 5 E4 executed · 1 HOLD respected)
//   - Shadow 1-day operational agreement >= 90% and fail-closed below 90% / empty set
//   - Failure path 1: event read failure injection -> omission & failure recorded in ledger & receipt
//   - Failure path 2: ledger write failure injection -> failure recorded & NOT counted as signed/completed
//   - Failure path 3: concurrent duplicate event injection -> deduplicated signing & observed in ledger
//   - Failure path 4: mid-day restart injection -> pre-restart & post-restart ledger rows & complete finish
import { execFileSync } from 'node:child_process';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../nexus/cell-writer-lease.js';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideReviewer, loadReviewMixPolicy } from '../review-mix/index.js';
import { loadCard } from '../../loop-agent/card.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentPorts } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, liveReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { dispatchTrainReview } from '../../land-graph/train/review-dispatch.js';
import { livePaths } from '../../land-graph/train/live.js';
import { liveReviewIo } from '../stage-ledger/review-live.js';
import { evaluateJudShadowAgreement, runJudKingdomDay, type JudShadowCase } from './index.js';

const roots: string[] = [];
const mkRoot = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'jud-kingdom-day-test-'));
  roots.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('JUD-LOOP-KINGDOM 1-day runner', () => {
  test('1-day run completes with JUD tabs 0, 20 green signed, 3 independent security reviews, 5 E4 executed, 1 HOLD respected', async () => {
    const root = mkRoot();
    const receipt = await runJudKingdomDay({
      stateRoot: root,
      seed: 1,
      engine: 'legacy',
      days: 1,
      greenCount: 20,
      securityCount: 3,
      e4Count: 5,
      holdCount: 1,
    });

    expect(receipt.judTabsActive).toBe(0);
    expect(receipt.judTabMailCount).toBe(0);
    expect(receipt.counts.greenSigned).toBe(20);
    expect(receipt.counts.securityReviewed).toBe(3);
    expect(receipt.counts.securityVetoHolds).toBe(1);
    expect(receipt.counts.securityCleanSigned).toBe(2);
    expect(receipt.counts.e4Executed).toBe(5);
    expect(receipt.counts.e4Signed).toBe(5);
    expect(receipt.counts.holdRespected).toBe(1);
    expect(receipt.shadowAgreement.operationalSwitchReady).toBe(true);
    expect(existsSync(receipt.receiptPath)).toBe(true);
    expect(existsSync(receipt.ledgerPath)).toBe(true);
    expect(receipt.ledgerRowCount).not.toBe(0);

    // Every security-4 pick must use an independent reviewer family (author != reviewer family).
    expect(receipt.securityPicks).toHaveLength(3);
    for (const pick of receipt.securityPicks) {
      expect(pick).toContain(':security-4:');
      const [, reviewer, , author] = pick.split(':');
      const family: Record<string, string> = { terra: 'codex', 'claude-acp': 'claude', 'gemini-acp': 'gemini', 'agy-claude': 'claude', grok: 'grok' };
      expect(['claude', 'gemini']).toContain(author);
      expect(family[reviewer!]).toBeDefined();
      expect(family[reviewer!]).not.toBe(author);
      if (pick.endsWith(':claude')) expect(pick).toContain(':gemini-acp:');
      if (pick.endsWith(':gemini')) expect(['claude-acp', 'agy-claude', 'terra', 'grok']).toContain(pick.split(':')[1]);
    }
  });

  test('shadow agreement evaluator fails closed on empty input or below 90%', () => {
    expect(evaluateJudShadowAgreement([]).operationalSwitchReady).toBe(false);
    const low: JudShadowCase[] = Array.from({ length: 10 }, (_, i) => ({
      id: `s-${i}`,
      actualVerdict: 'sign',
      shadowVerdict: i < 8 ? 'sign' : 'hold',
    }));
    const lowReport = evaluateJudShadowAgreement(low);
    expect(lowReport.agreementPct).toBe(80);
    expect(lowReport.operationalSwitchReady).toBe(false);
  });

  test('failure paths 1 & 2: event read failure and ledger write failure are recorded and never counted as signed', async () => {
    const root = mkRoot();
    const receipt = await runJudKingdomDay({
      stateRoot: root,
      seed: 2,
      engine: 'graph',
      days: 1,
      greenCount: 4,
      securityCount: 0,
      e4Count: 0,
      holdCount: 0,
      faults: {
        eventReadFailureCell: 'JKD2-GREEN-01',
        ledgerWriteFailureCell: 'JKD2-GREEN-02',
      },
    });

    expect(receipt.readFailures).toHaveLength(1);
    expect(receipt.readFailures[0]?.cell).toBe('JKD2-GREEN-01');
    expect(receipt.writeFailures).toHaveLength(1);
    expect(receipt.writeFailures[0]?.cell).toBe('JKD2-GREEN-02');
    expect(receipt.counts.greenSigned).toBe(2);
    expect(receipt.signedCells).not.toContain('JKD2-GREEN-01');
    expect(receipt.signedCells).not.toContain('JKD2-GREEN-02');

    const ledgerText = readFileSync(receipt.ledgerPath, 'utf8');
    expect(ledgerText).toContain('"kind":"event-read-failure"');
    expect(ledgerText).toContain('"kind":"ledger-write-failure"');
  });

  test('failure path 3: concurrent duplicate event delivery signs once and records duplicate observation', async () => {
    const root = mkRoot();
    const receipt = await runJudKingdomDay({
      stateRoot: root,
      seed: 3,
      engine: 'legacy',
      days: 1,
      greenCount: 3,
      securityCount: 0,
      e4Count: 0,
      holdCount: 0,
      faults: { duplicateCell: 'JKD3-GREEN-01' },
    });

    expect(receipt.duplicateObserved).toHaveLength(1);
    expect(receipt.duplicateObserved[0]).toMatchObject({ cell: 'JKD3-GREEN-01', deliveries: 2, signedOnce: true });
    expect(receipt.counts.greenSigned).toBe(3);
  });

  test('failure path 4: mid-day restart preserves pre-restart and post-restart ledger entries and completes cleanly', async () => {
    const root = mkRoot();
    const receipt = await runJudKingdomDay({
      stateRoot: root,
      seed: 4,
      engine: 'graph',
      days: 1,
      greenCount: 6,
      securityCount: 3,
      e4Count: 5,
      holdCount: 1,
      faults: { midDayRestart: true },
    });

    expect(receipt.restartSummary.performed).toBe(true);
    expect(receipt.restartSummary.preRestartSigned).not.toBe(0);
    expect(receipt.restartSummary.postRestartSigned).not.toBe(0);
    expect(receipt.counts.greenSigned).toBe(6);
    expect(receipt.counts.securityReviewed).toBe(3);
    expect(receipt.counts.e4Executed).toBe(5);
    expect(receipt.counts.holdRespected).toBe(1);
    expect(receipt.judTabMailCount).toBe(0);

    const ledgerText = readFileSync(receipt.ledgerPath, 'utf8');
    expect(ledgerText).toContain('"phase":"phase-1"');
    expect(ledgerText).toContain('"kind":"restart-boundary"');
    expect(ledgerText).toContain('"phase":"phase-2"');
  });

  for (const fromTrain of [false, true]) test(`review-loop launches in the ${fromTrain ? 'train' : 'default'} checkout without a launcher GH_REPO`, async () => {
    const root = mkRoot();
    const stateRoot = join(root, 'state');
    const slotRoot = join(root, 'slots');
    const fakeRepo = join(root, 'fake-repo.git');
    const trainRepo = join(root, 'train-repo');
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    mkdirSync(slotRoot, { recursive: true });
    mkdirSync(fakeRepo, { recursive: true });
    const head = 'abcdef1234567890abcdef1234567890abcdef12';
    fileLeaseStore(cellWriterLeasePath(stateRoot)).append({
      cell: 'JUD-LOOP-KINGDOM', version: '0.4.2', seat: 'TC', worktree: fakeRepo, head,
      startedAt: '2026-12-01T00:00:00.000Z', endedAt: null, lastReceiptAt: null, lastReceipt: null,
      assignment: { worker: 'test-worker', brain: 'gemini', host: 'test-host', door: 'door' },
    });
    writeFileSync(
      join(stateRoot, 'land-graph', 'ledger.jsonl'),
      `${JSON.stringify({ event: 'decision', at: '2026-12-01T03:00:00.000Z', pr: 41197, head, cls: 'review-required' })}\n`,
    );

    const prevSlot = process.env.ELANOUS_REVIEW_SLOT_ROOT;
    const prevGhRepo = process.env.GH_REPO;
    const ghCalls: Array<{ args: string[]; cwd?: string; ghRepo?: string }> = [];
    const spawnCalls: Array<{ args: readonly string[]; cwd?: string; ghRepo?: string }> = [];

    try {
      process.env.ELANOUS_REVIEW_SLOT_ROOT = slotRoot;
      delete process.env.GH_REPO;

      if (fromTrain) {
        execFileSync('git', ['init', '-q', trainRepo]);
        execFileSync('git', ['-C', trainRepo, 'remote', 'add', 'origin', 'https://github.com/acme/train-repo.git']);
        const paths = livePaths({ LAND_TRAIN_REPO: trainRepo });
        expect(dispatchTrainReview(liveReviewIo(stateRoot), 41197, head, new Date('2026-12-01T03:01:00.000Z'), {
          trainRepo: paths.repo,
        }).state).toBe('asked');
      }
      const expectedRoot = fromTrain ? trainRepo : fakeRepo;
      const expectedSlug = fromTrain ? 'acme/train-repo' : 'acme/demo-repo';
      const card = loadCard('review-loop');
      expect(acquireLease(fileLeaseStore(cellWriterLeasePath(stateRoot)), {
        cell: 'JUD-LOOP-KINGDOM', version: 'fixture', seat: 'HAND-AGY-3', worktree: '', head, nowMs: 0,
        assignment: { worker: 'HAND-AGY-3', brain: 'gemini', host: null, door: 'fleet-spawn' },
      }).ok).toBe(true);

      const deps = liveReviewLoopDeps(
        { stateRoot, card },
        {
          resolveRepo: () => ({ root: fakeRepo, slug: 'acme/demo-repo' }),
          runGh: (args, opts) => {
            ghCalls.push({ args, cwd: opts?.cwd, ghRepo: opts?.env?.GH_REPO });
            return {
              ok: true,
              stdout: JSON.stringify(args[1]?.includes('/commits?')
                ? [{ commit: { message: 'feat: jud kingdom' } }]
                : { head: { ref: 'hand-agy-3/jud-loop-kingdom', sha: head }, title: 'feat: jud kingdom', body: '' }),
            };
          },
          spawnReview: (args, opts) => {
            spawnCalls.push({ args, cwd: opts.cwd, ghRepo: opts.env.GH_REPO });
            return { pid: 99123, unref: () => {} };
          },
        },
      );

      // Missing commits cannot establish a shared review identity, in either checkout.
      expect(deps.sameIdentity?.(41197, head, 'f'.repeat(40), undefined, fromTrain ? trainRepo : undefined)).toBe(false);

      // 1) authorFamilies uses REST with cwd + GH_REPO and caches into pr-authors.json
      const firstFamilies = deps.authorFamilies?.(41197, head, fromTrain ? trainRepo : undefined);
      expect(firstFamilies).toEqual(['gemini']);
      expect(ghCalls).toHaveLength(2);
      expect(ghCalls[0]?.args).toEqual(['api', 'repos/{owner}/{repo}/pulls/41197']);
      expect(ghCalls[1]?.args).toEqual(['api', 'repos/{owner}/{repo}/pulls/41197/commits?per_page=100']);
      expect(ghCalls[0]?.cwd).toBe(expectedRoot);
      expect(ghCalls[0]?.ghRepo).toBe(expectedSlug);
      expect(ghCalls[1]?.cwd).toBe(expectedRoot);
      expect(ghCalls[1]?.ghRepo).toBe(expectedSlug);
      expect(existsSync(join(stateRoot, 'loop-agents', 'review-loop', 'pr-authors.json'))).toBe(true);

      // Second lookup hits pr-authors.json cache (0 additional gh calls)
      expect(deps.authorFamilies?.(41197, head, fromTrain ? trainRepo : undefined)).toEqual(['gemini']);
      expect(ghCalls).toHaveLength(2);

      // 2) Full observe -> plan -> review act succeeds with subjects != 0 and passes cwd + GH_REPO to spawned self review
      const mixPolicy = loadReviewMixPolicy();
      const deterministicDeps = {
        ...deps,
        decide: (pr: number, authorFamilies?: readonly string[]) =>
          decideReviewer({
            pr,
            policy: mixPolicy,
            ...(authorFamilies !== undefined ? { authorFamilies } : {}),
            signals: {
              codexLevel: 'L0',
              grokUsable: true, weeklyUsableAt: () => true,
              geminiBlocked: null,
              claude: { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false },
            },
          }),
      };
      const body = createReviewLoopBody({ stateRoot, card }, deterministicDeps);
      const ports: AgentPorts = {
        memory: fileAgentMemory(stateRoot, 'review-loop', card.supervisor),
        post: () => 1,
        beat: () => {},
      };
      const { report } = await supervisorTick(card, body, ports, new Date('2026-12-01T03:05:00.000Z'));
      expect(report.subjects).toBe(1);
      expect(report.planned).toBe(1);
      expect(report.acted).toHaveLength(1);
      expect(spawnCalls).toHaveLength(1);
      expect(spawnCalls[0]?.cwd).toBe(expectedRoot);
      expect(spawnCalls[0]?.ghRepo).toBe(expectedSlug);
      expect(spawnCalls[0]?.args[0]).toBe('self');
      expect(spawnCalls[0]?.args[1]).toBe('review');
      expect(spawnCalls[0]?.args[2]).toBe('41197');
      // Independence: gemini author is never reviewed by gemini-acp
      expect(report.acted[0]).not.toContain('gemini-acp');
      expect(spawnCalls[0]?.args.join(' ')).not.toContain('gemini-acp');
    } finally {
      if (prevSlot === undefined) delete process.env.ELANOUS_REVIEW_SLOT_ROOT;
      else process.env.ELANOUS_REVIEW_SLOT_ROOT = prevSlot;
      if (prevGhRepo === undefined) delete process.env.GH_REPO;
      else process.env.GH_REPO = prevGhRepo;
    }
  });
});
