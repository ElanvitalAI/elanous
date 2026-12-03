import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runFinisher, settle, type FinishBook } from '../../land-graph/finisher.js';
import { tickLand } from '../../land-graph/land-graph.js';
import {
  createPredictivePrefetchEngine,
  defaultPredictivePrefetchPolicyPath,
  loadPredictivePrefetchPolicy,
  predictNextCell,
  type CellCandidate,
} from './index.js';
import {
  boardCellsToPrefetchCandidates,
  consumeOrPrepareWorkPrefetchLive,
  prefetchEventsPath,
  prefetchStatePath,
  preparePrefetchOnWorkEndedLive,
  prepareSpeculativePregateLive,
  readPrefetchKpi,
  settleSpeculativePregateLive,
} from './live.js';

const tmpRoots: string[] = [];
afterEach(() => {
  while (tmpRoots.length) rmSync(tmpRoots.pop()!, { recursive: true, force: true });
});

const REPO = resolve(import.meta.dir, '../../..');
const POLICY_PATH = defaultPredictivePrefetchPolicyPath(REPO);

const SAMPLE_CANDIDATES: readonly CellCandidate[] = [
  { id: 'CELL-P1-A', priority: 'P1', release: '0.4.7', owner: 'OP/claude', ready: true, doneCriterion: 'sim pass', refs: ['cell:CELL-P1-A'] },
  { id: 'CELL-P0-TOP', priority: 'P0', release: '0.4.7', owner: 'OP/claude', ready: true, doneCriterion: 'p0 proof', refs: ['cell:CELL-P0-TOP'] },
  { id: 'CELL-BLOCKED', priority: 'P0', release: '0.4.7', owner: 'OP/claude', ready: false },
];

describe('PREDICTIVE-PREFETCH', () => {
  test('loads predictive-prefetch policy YAML and selects highest-priority ready cell', () => {
    const policy = loadPredictivePrefetchPolicy(POLICY_PATH);
    expect(policy.version).toBe(1);
    expect(policy.stages.next_cell_bundle.enabled).toBe(true);
    expect(policy.stages.next_action_recall.enabled).toBe(true);
    expect(policy.stages.speculative_pregate.enabled).toBe(true);

    const picked = predictNextCell(SAMPLE_CANDIDATES, { preferredOwner: 'OP/claude' });
    expect(picked?.id).toBe('CELL-P0-TOP');
  });

  test('hit consumes prefetched bundle and reduces start latency; different cell discards bundle cleanly', () => {
    const policy = loadPredictivePrefetchPolicy(POLICY_PATH);
    const engine = createPredictivePrefetchEngine({ policy, now: () => 1_000 });

    const prep1 = engine.prepareForHand({
      handSeat: 'HAND-1',
      candidates: SAMPLE_CANDIDATES,
      preferredOwner: 'OP/claude',
      recallHints: ['recent-ratchet-lesson'],
    });
    expect(prep1.prepared).toBe(true);
    expect(prep1.bundle?.predictedCellId).toBe('CELL-P0-TOP');
    expect(prep1.bundle?.context.doneCriterion).toBe('p0 proof');

    // Hit -> start latency strictly decreases
    const coldMs = 10_000;
    const hit = engine.claimCell({ handSeat: 'HAND-1', chosenCellId: 'CELL-P0-TOP', coldStartLatencyMs: coldMs });
    expect(hit.outcome).toBe('hit');
    expect(hit.startLatencyMs).toBeLessThan(coldMs);
    expect(hit.savedLatencyMs).toBe(policy.stages.next_cell_bundle.savedStartLatencyMs);
    expect(hit.wastedCostUsd).toBe(0);

    // Prepare again, then hand chooses a DIFFERENT cell -> bundle is discarded cleanly
    const prep2 = engine.prepareForHand({
      handSeat: 'HAND-1',
      candidates: SAMPLE_CANDIDATES,
      excludeIds: ['CELL-P0-TOP'],
    });
    expect(prep2.prepared).toBe(true);
    expect(prep2.bundle?.predictedCellId).toBe('CELL-P1-A');

    const miss = engine.claimCell({ handSeat: 'HAND-1', chosenCellId: 'CELL-SURPRISE', coldStartLatencyMs: coldMs });
    expect(miss.outcome).toBe('discarded');
    expect(miss.startLatencyMs).toBe(coldMs);
    expect(miss.wastedCostUsd).toBe(policy.stages.next_cell_bundle.estimatedCostUsd);
  });

  test('enforces mispredict budget cap and tracks hit-rate KPI >= target', () => {
    const base = loadPredictivePrefetchPolicy(POLICY_PATH);
    const tightPolicy = {
      ...base,
      maxMispredictBudgetWindowUsd: base.stages.speculative_pregate.estimatedCostUsd,
    };
    const engine = createPredictivePrefetchEngine({ policy: tightPolicy, now: () => 2_000 });

    // One speculative_pregate misprediction fills the tight mispredict window budget
    const prep = engine.prepareForHand({
      handSeat: 'HAND-2',
      candidates: SAMPLE_CANDIDATES,
      stage: 'speculative_pregate',
    });
    expect(prep.prepared).toBe(true);
    const miss = engine.claimCell({ handSeat: 'HAND-2', chosenCellId: 'OTHER-CELL', coldStartLatencyMs: 30_000 });
    expect(miss.outcome).toBe('discarded');

    // Next speculative_pregate is blocked by mispredict budget cap
    const blocked = engine.prepareForHand({
      handSeat: 'HAND-2',
      candidates: SAMPLE_CANDIDATES,
      stage: 'speculative_pregate',
    });
    expect(blocked.prepared).toBe(false);
    expect(blocked.reason).toBe('budget-cap-reached');
    expect(engine.kpi().budgetBreached).toBe(false);
  });

  test('live store persists across work-end -> work-next claim, hit/discard KPIs, concurrent PR pregate settlement, and windowed budget cap', () => {
    const root = mkdtempSync(join(tmpdir(), 'prefetch-live-'));
    tmpRoots.push(root);
    const eventsPath = prefetchEventsPath(root);

    const candidates = boardCellsToPrefetchCandidates(
      [
        { id: 'CELL-DONE', title: 'finished', status: 'green', priority: 'P0', updatedAt: '2026-12-02T00:00:00Z' },
        { id: 'CELL-NEXT-1', title: 'first ready docs/a.md', status: 'yellow', priority: 'P0', owner: 'OP', doneCriterion: 'wire A', updatedAt: '2026-12-02T00:00:00Z' },
        { id: 'CELL-NEXT-2', title: 'second ready', status: 'yellow', priority: 'P1', owner: 'TC', doneCriterion: 'wire B', updatedAt: '2026-12-02T00:00:00Z' },
        { id: 'CELL-NEXT-3', title: 'third ready', status: 'yellow', priority: 'P2', owner: 'TC', doneCriterion: 'wire C', updatedAt: '2026-12-02T00:00:00Z' },
      ],
      '0.4.7',
    );

    // 1. Hand completes CELL-DONE -> pre-bundles CELL-NEXT-1 to disk before work next
    const ended = preparePrefetchOnWorkEndedLive({
      stateRoot: root,
      handSeat: 'HAND-AGY-5',
      endedCellId: 'CELL-DONE',
      candidates,
      preferredOwner: 'OP',
      nowMs: 10_000,
    });
    expect(ended.nextPrepared.prepared).toBe(true);
    expect(ended.nextPrepared.bundle?.predictedCellId).toBe('CELL-NEXT-1');
    expect(existsSync(prefetchStatePath(root, 'work'))).toBe(true);

    // 2. Hand claims CELL-NEXT-1 -> hit saves latency, records event, pre-bundles CELL-NEXT-2
    const claimHit = consumeOrPrepareWorkPrefetchLive({
      stateRoot: root,
      handSeat: 'HAND-AGY-5',
      chosenCellId: 'CELL-NEXT-1',
      coldStartLatencyMs: 6_000,
      candidates,
      preferredOwner: 'TC',
      eventsPath,
      nowMs: 11_000,
    });
    expect(claimHit.evaluation.outcome).toBe('hit');
    expect(claimHit.evaluation.savedLatencyMs).toBe(4_500);
    expect(claimHit.consumedBundle?.context.doneCriterion).toBe('wire A');
    expect(claimHit.consumedBundle?.context.refs).toContain('pointer:docs/a.md');
    expect(claimHit.nextPrepared.prepared).toBe(true);
    expect(claimHit.nextPrepared.bundle?.predictedCellId).toBe('CELL-NEXT-2');

    // 3. Hand picks CELL-NEXT-3 instead of CELL-NEXT-2 -> cleanly discards & records cost in dedicated events ledger
    const claimMiss = consumeOrPrepareWorkPrefetchLive({
      stateRoot: root,
      handSeat: 'HAND-AGY-5',
      chosenCellId: 'CELL-NEXT-3',
      coldStartLatencyMs: 6_000,
      candidates,
      eventsPath,
      nowMs: 12_000,
    });
    expect(claimMiss.evaluation.outcome).toBe('discarded');
    expect(claimMiss.evaluation.wastedCostUsd).toBe(0.002);
    expect(readFileSync(eventsPath, 'utf8')).toContain('"outcome":"hit"');

    // 4. Concurrent PR finisher jobs are tracked per PR so settling PR A never discards PR B/C
    const sha = 'a'.repeat(40);
    const prA = { number: 49101, head: sha, base: 'main', draft: false, state: 'OPEN' as const, title: 'spec A', author: 'HAND-AGY-5', files: ['src/a.ts'] };
    const prB = { number: 49102, head: sha, base: 'main', draft: false, state: 'OPEN' as const, title: 'spec B', author: 'HAND-AGY-5', files: ['src/b.ts'] };
    const prC = { number: 49103, head: sha, base: 'main', draft: false, state: 'OPEN' as const, title: 'spec C', author: 'HAND-AGY-5', files: ['src/c.ts'] };
    const book: FinishBook = { jobs: {} };
    const launched = runFinisher(
      book,
      [
        { pr: prA, kind: 'pregate', need: 'receipt' },
        { pr: prB, kind: 'pregate', need: 'receipt' },
        { pr: prC, kind: 'pregate', need: 'receipt' },
      ],
      {
        stateRoot: root,
        now: () => new Date(13_000),
        launchPregate: (p) => ({ ok: true, pid: p.number }),
        alive: () => false,
        hasReceipt: () => ({ baseline: true }),
        refresh: () => ({ result: 'up-to-date' }),
      },
      true,
    );
    expect(launched.map((l) => l.state)).toEqual(['queued', 'queued', 'queued']);

    const settled = settle(book, {
      stateRoot: root,
      now: () => new Date(14_000),
      alive: () => false,
      hasReceipt: () => ({ baseline: true }),
      headNow: () => sha,
    });
    expect(settled.map((s) => s.state)).toEqual(['pass', 'pass', 'pass']);
    expect(readPrefetchKpi(root, 'land', undefined, 14_000)).toMatchObject({ hits: 3, discardedCount: 0, mispredictCostUsd: 0 });
    expect(readPrefetchKpi(root, 'work', undefined, 14_000)).toMatchObject({ hits: 1, misses: 1 });

    // 5. Windowed misprediction budget gates optional speculative pregate WITHOUT ever blocking mandatory PR finishing,
    // and rolls over after prefetchTtlMs (600s)
    for (let i = 0; i < 17; i++) {
      const n = 49200 + i;
      const b2: FinishBook = { jobs: {} };
      runFinisher(
        b2,
        [{ pr: { ...prA, number: n }, kind: 'pregate', speculative: true }],
        {
          stateRoot: root,
          now: () => new Date(20_000 + i * 100),
          launchPregate: () => ({ ok: true, pid: 200 + i }),
          alive: () => false,
          hasReceipt: () => null,
          refresh: () => ({ result: 'up-to-date' }),
        },
        true,
      );
      settleSpeculativePregateLive({ stateRoot: root, prNumber: n, head: sha, matched: false, nowMs: 20_050 + i * 100 });
    }

    const speculativeCapped = runFinisher(
      { jobs: {} },
      [{ pr: { ...prA, number: 49998 }, kind: 'pregate', speculative: true }],
      {
        stateRoot: root,
        now: () => new Date(30_000),
        launchPregate: () => ({ ok: true, pid: 998 }),
        alive: () => false,
        hasReceipt: () => null,
        refresh: () => ({ result: 'up-to-date' }),
      },
      true,
    );
    expect(speculativeCapped[0]).toMatchObject({ state: 'busy', why: 'speculative pregate budget-cap-reached' });

    const mandatoryStillRuns = runFinisher(
      { jobs: {} },
      [{ pr: { ...prA, number: 49999 }, kind: 'pregate' }],
      {
        stateRoot: root,
        now: () => new Date(30_100),
        launchPregate: () => ({ ok: true, pid: 999 }),
        alive: () => false,
        hasReceipt: () => null,
        refresh: () => ({ result: 'up-to-date' }),
      },
      true,
    );
    expect(mandatoryStillRuns[0]?.state).toBe('queued');

    // Past the 600s TTL window, mispredictCostUsd resets and speculative pregate resumes cleanly
    const windowMs = loadPredictivePrefetchPolicy(POLICY_PATH).prefetchTtlMs;
    const afterWindow = runFinisher(
      { jobs: {} },
      [{ pr: { ...prA, number: 50000 }, kind: 'pregate', speculative: true }],
      {
        stateRoot: root,
        now: () => new Date(30_000 + windowMs + 1_000),
        launchPregate: () => ({ ok: true, pid: 1000 }),
        alive: () => false,
        hasReceipt: () => null,
        refresh: () => ({ result: 'up-to-date' }),
      },
      true,
    );
    expect(afterWindow[0]?.state).toBe('queued');
  });

  test('migrates schema v1 in-flight land bundles cleanly into schema v2 state.json without copying work KPIs', () => {
    const root = mkdtempSync(join(tmpdir(), 'prefetch-migrate-'));
    tmpRoots.push(root);
    const sha = 'b'.repeat(40);
    const statePath = prefetchStatePath(root);
    mkdirSync(join(root, 'predictive-prefetch'), { recursive: true });
    writeFileSync(
      statePath,
      JSON.stringify({
        schema: 1,
        seq: 4,
        preparedCount: 4,
        hits: 9,
        misses: 3,
        discardedCount: 1,
        totalSavedLatencyMs: 29_500,
        mispredictCostUsd: 0.015,
        windowStartedAtMs: 50_000,
        bundlesBySeat: {
          'HAND-AGY-5': [
            {
              bundleId: 'pf-1-W1',
              handSeat: 'HAND-AGY-5',
              predictedCellId: 'W1',
              stage: 'next_cell_bundle',
              createdAtMs: 50_000,
              expiresAtMs: 650_000,
              estimatedCostUsd: 0.002,
              savedStartLatencyMs: 4_500,
              context: { doneCriterion: 'done W1', refs: ['cell:W1'], briefCard: 'W1', recallHints: [] },
              state: 'prepared',
            },
          ],
          'LAND-GRAPH': [
            {
              bundleId: 'pf-2-pr:49555',
              handSeat: 'LAND-GRAPH',
              predictedCellId: `pr:49555@${sha}`,
              stage: 'speculative_pregate',
              createdAtMs: 50_000,
              expiresAtMs: 650_000,
              estimatedCostUsd: 0.015,
              savedStartLatencyMs: 25_000,
              context: { doneCriterion: 'pregate 49555', refs: ['pr:49555'], briefCard: 'pr 49555', recallHints: [] },
              state: 'prepared',
            },
          ],
        },
      }),
    );

    // Ambiguous v1 mixed work KPIs (9 hits / 3 misses) are kept on work and never copied onto land
    expect(readPrefetchKpi(root, 'land', undefined, 60_000)).toMatchObject({ preparedCount: 1, hits: 0, misses: 0 });
    expect(readPrefetchKpi(root, 'work', undefined, 60_000)).toMatchObject({ hits: 9, misses: 3 });

    const migratedSettle = settleSpeculativePregateLive({ stateRoot: root, prNumber: 49555, head: sha, matched: true, nowMs: 61_000 });
    expect(migratedSettle.outcome).toBe('hit');
    expect(readPrefetchKpi(root, 'land', undefined, 62_000).hits).toBe(1);

    const upgraded = JSON.parse(readFileSync(statePath, 'utf8')) as {
      schema: number;
      work: { bundlesBySeat: Record<string, unknown[]> };
      land: { hits: number };
    };
    expect(upgraded.schema).toBe(2);
    expect(upgraded.work.bundlesBySeat['HAND-AGY-5']).toHaveLength(1);
    expect(upgraded.work.bundlesBySeat['LAND-GRAPH']).toBeUndefined();
    expect(upgraded.land.hits).toBe(1);
  });

  test('builds recallHints from predicted candidate (not first ready item), reserves concurrent budget across seats, cleans up launch failures, and marks dependency/review-blocked land pregates speculative', async () => {
    const root = mkdtempSync(join(tmpdir(), 'prefetch-fixes-'));
    tmpRoots.push(root);
    const policy = loadPredictivePrefetchPolicy(POLICY_PATH);

    // 1. P1 appears before P0 in array order, but policy predicts P0 -> recallHints must come from P0's pointers/text
    const mixedOrder: CellCandidate[] = [
      { id: 'P1-FIRST', priority: 'P1', release: '0.4.7', ready: true, doneCriterion: 'p1', refs: ['cell:P1-FIRST', 'pointer:docs/p1-wrong.md'] },
      { id: 'P0-SECOND', priority: 'P0', release: '0.4.7', ready: true, doneCriterion: 'p0', refs: ['cell:P0-SECOND', 'pointer:docs/p0-right.md'] },
    ];
    const prepEnd = preparePrefetchOnWorkEndedLive({
      stateRoot: root,
      handSeat: 'HAND-AGY-5',
      endedCellId: 'DONE-0',
      candidates: mixedOrder,
      nowMs: 1_000,
    });
    expect(prepEnd.nextPrepared.prepared).toBe(true);
    expect(prepEnd.nextPrepared.bundle?.predictedCellId).toBe('P0-SECOND');
    expect(prepEnd.nextPrepared.bundle?.context.recallHints).toContain('pointer:docs/p0-right.md');
    expect(prepEnd.nextPrepared.bundle?.context.recallHints).not.toContain('pointer:docs/p1-wrong.md');

    const claimSwitch = consumeOrPrepareWorkPrefetchLive({
      stateRoot: root,
      handSeat: 'HAND-AGY-5',
      chosenCellId: 'P0-SECOND',
      candidates: mixedOrder,
      nowMs: 2_000,
    });
    expect(claimSwitch.evaluation.outcome).toBe('hit');
    expect(claimSwitch.consumedBundle?.context.recallHints).toContain('pointer:docs/p0-right.md');
    expect(claimSwitch.nextPrepared.bundle?.predictedCellId).toBe('P1-FIRST');
    expect(claimSwitch.nextPrepared.bundle?.context.recallHints).toContain('pointer:docs/p1-wrong.md');

    // 2. Concurrent budget reservation prevents exceeding maxMispredictBudgetWindowUsd when parallel bundles remain prepared
    const engine = createPredictivePrefetchEngine({ policy, now: () => 5_000 });
    const costPerSpec = policy.stages.speculative_pregate.estimatedCostUsd;
    const capSlots = Math.floor(policy.maxMispredictBudgetWindowUsd / costPerSpec);
    for (let idx = 0; idx < capSlots; idx++) {
      const res = engine.prepareForHand({
        handSeat: `PR-${idx}`,
        stage: 'speculative_pregate',
        candidates: [{ id: `pr:${idx}@h`, priority: 'P1', release: 'land', ready: true }],
      });
      expect(res.prepared).toBe(true);
    }
    const overConcurrent = engine.prepareForHand({
      handSeat: 'PR-OVER',
      stage: 'speculative_pregate',
      candidates: [{ id: 'pr:over@h', priority: 'P1', release: 'land', ready: true }],
    });
    expect(overConcurrent).toEqual({ prepared: false, reason: 'budget-cap-reached' });

    // 3. Failed pregate launch removes the speculative bundle cleanly without polluting preparedCount or blocking retry
    const landRoot = mkdtempSync(join(tmpdir(), 'prefetch-launch-fail-'));
    tmpRoots.push(landRoot);
    const prFail = { number: 49301, head: 'c'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 'launch fail', author: 'HAND-AGY-5', files: ['src/x.ts'] };
    const failedBook: FinishBook = { jobs: {} };
    const failLaunch = runFinisher(
      failedBook,
      [{ pr: prFail, kind: 'pregate', speculative: true }],
      {
        stateRoot: landRoot,
        now: () => new Date(10_000),
        launchPregate: () => ({ ok: false, why: 'no slot' }),
        alive: () => false,
        hasReceipt: () => null,
        refresh: () => ({ result: 'up-to-date' }),
      },
      true,
    );
    expect(failLaunch[0]?.state).toBe('busy');
    expect(readPrefetchKpi(landRoot, 'land', undefined, 10_000)).toMatchObject({ preparedCount: 0, misses: 0, discardedCount: 0 });
    expect(loadUnifiedOrBundlesEmpty(landRoot, prFail.number)).toBe(true);

    // 4. Live tickLand marks pregate on an `after:`-blocked PR as speculative:true while mandatory PR stays non-speculative
    const tickRoot = mkdtempSync(join(tmpdir(), 'prefetch-tick-spec-'));
    tmpRoots.push(tickRoot);
    const orgPath = join(tickRoot, 'federation.yaml');
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const depPr = { number: 49400, head: 'd'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 'dep', author: 'HAND-AGY-5', files: ['src/dep.ts'] };
    const specPr = { number: 49401, head: 'e'.repeat(40), base: 'main', draft: false, state: 'OPEN' as const, title: 'after dep', body: 'after: #49400', author: 'HAND-AGY-5', files: ['src/spec.ts'] };
    // Exhaust budget so only mandatory PRs launch while speculative PR yields
    for (let i = 0; i < capSlots + 1; i++) {
      prepareSpeculativePregateLive({ stateRoot: tickRoot, prNumber: 49500 + i, head: 'f'.repeat(40), nowMs: 20_000 + i });
      settleSpeculativePregateLive({ stateRoot: tickRoot, prNumber: 49500 + i, head: 'f'.repeat(40), matched: false, nowMs: 20_000 + i });
    }
    const launchedPrs: number[] = [];
    const tOut = await tickLand({
      mode: 'live',
      now: () => new Date(25_000),
      stateRoot: tickRoot,
      slots: 1,
      org: { path: orgPath },
      listPrs: async () => [depPr, specPr],
      prNow: async (n) => (n === depPr.number ? depPr : specPr),
      receipt: () => null,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 0, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => undefined,
      record: () => undefined,
      finisher: {
        launchPregate: (pr) => { launchedPrs.push(pr.number); return { ok: true, pid: pr.number }; },
        alive: () => false,
        refresh: () => ({ result: 'up-to-date' }),
      },
    });
    expect(launchedPrs).toEqual([depPr.number]);
    expect(tOut.finisher).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pr: depPr.number, state: 'queued' }),
        expect.objectContaining({ pr: specPr.number, state: 'busy', why: 'speculative pregate budget-cap-reached' }),
      ]),
    );
  });
});

function loadUnifiedOrBundlesEmpty(root: string, prNumber: number): boolean {
  const raw = JSON.parse(readFileSync(prefetchStatePath(root), 'utf8')) as { land?: { bundlesBySeat?: Record<string, unknown[]> } };
  return !raw.land?.bundlesBySeat?.[`PR-${prNumber}`]?.length;
}
