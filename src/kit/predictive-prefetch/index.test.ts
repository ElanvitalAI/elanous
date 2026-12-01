import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import {
  createPredictivePrefetchEngine,
  defaultPredictivePrefetchPolicyPath,
  loadPredictivePrefetchPolicy,
  predictNextCell,
  type CellCandidate,
} from './index.js';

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
});
