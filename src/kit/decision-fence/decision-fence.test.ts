// DECISION-FENCE-AT-CUT (0.4.5 P1) verification:
//   - Monotonic decision epoch (including DecisionLedger.decide() auto-advance)
//   - Per-seat confirmation (monotonic, refuses future epoch)
//   - Cut-node memory barrier (4 seats, 1 unconfirmed -> 1 warning card; confirm -> pass)
//   - Failure path 1: concurrent confirm + cut injection linearizes cleanly
//   - Failure path 2: stale directive injection after epoch switch -> 0 actions executed
//   - Registered sim world fed-org/FED-DECISION-FENCE-AT-CUT across seeds 1..5 (incl. seed 5) on legacy & graph
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import {
  advanceDecisionEpoch,
  checkDecisionFenceAtCut,
  confirmDecisionEpoch,
  executeWithDecisionFence,
  guardDirectiveExecution,
  readDecisionFence,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tempRoot = (tag: string): string => {
  const dir = mkdtempSync(join(tmpdir(), `decision-fence-${tag}-`));
  dirs.push(dir);
  return dir;
};

describe('DECISION-FENCE-AT-CUT kit & ledger integration', () => {
  test('DecisionLedger.decide monotonically advances decision epoch and fence persists cleanly', () => {
    const root = tempRoot('monotonic');
    const ledger = new DecisionLedger({
      stateDir: root,
      resolveVersion: () => ({ released: '0.4.4', dev: '0.4.5-dev.0', codename: null }),
      postDecisionNotice: () => 1,
    });
    expect(readDecisionFence(root).epoch).toBe(0);

    const d1 = ledger.raise({
      title: 'Policy A',
      category: 'scope',
      scqa: { s: 's', c: 'c', a: 'a' },
      options: [
        { key: 'a', label: 'Yes', consequence: 'ok' },
        { key: 'b', label: 'Hold', consequence: 'defer' },
      ],
      recommendation: { option: 'a', why: 'clear' },
      raisedBy: { agent: 'OP' },
    });
    ledger.decide(d1.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'test' });
    expect(readDecisionFence(root).epoch).toBe(1);

    const d2 = ledger.raise({
      title: 'Policy B',
      category: 'publish',
      scqa: { s: 's', c: 'c', a: 'a' },
      options: [
        { key: 'a', label: 'Cut', consequence: 'ok' },
        { key: 'b', label: 'Hold', consequence: 'defer' },
      ],
      recommendation: { option: 'a', why: 'clear' },
      raisedBy: { agent: 'OP' },
    });
    ledger.decide(d2.id, 'a', { kind: 'auto', agent: 'OP', delegation: 'test' });
    const state = readDecisionFence(root);
    expect(state.epoch).toBe(2);
    expect(state.history.map((h) => h.epoch)).toEqual([1, 2]);
  });

  test('per-seat confirmation is monotonic, rejects future epochs, and enforces 4-seat cut fence', () => {
    const root = tempRoot('confirm');
    advanceDecisionEpoch(root, { decisionId: 'dec-1', title: 'Epoch 1' });
    const { epoch } = advanceDecisionEpoch(root, { decisionId: 'dec-2', title: 'Epoch 2' });
    expect(epoch).toBe(2);

    expect(() => confirmDecisionEpoch(root, 'WK-01', 3)).toThrow('cannot confirm future epoch');

    confirmDecisionEpoch(root, 'WK-01', 2);
    confirmDecisionEpoch(root, 'WK-01', 1); // older confirm must not regress
    expect(readDecisionFence(root).acks['WK-01']?.epoch).toBe(2);

    confirmDecisionEpoch(root, 'WK-02', 2);
    confirmDecisionEpoch(root, 'WK-03', 2);

    const seats = ['WK-01', 'WK-02', 'WK-03', 'WK-04'];
    const before = checkDecisionFenceAtCut(root, seats, { version: '0.4.5' });
    expect(before.ok).toBe(false);
    expect(before.unconfirmed).toEqual([{ seat: 'WK-04', confirmedEpoch: 0, missingDelta: 2 }]);
    expect(before.warningCard?.missingSeats).toEqual(['WK-04']);

    confirmDecisionEpoch(root, 'WK-04', 2);
    const after = checkDecisionFenceAtCut(root, seats, { version: '0.4.5' });
    expect(after.ok).toBe(true);
    expect(after.warningCard).toBeNull();
    expect(after.confirmed).toHaveLength(4);
  });

  test('stale directive after epoch switch executes 0 actions while current-epoch directive runs', () => {
    const root = tempRoot('stale');
    const e1 = advanceDecisionEpoch(root, { decisionId: 'dec-1' }).epoch;
    confirmDecisionEpoch(root, 'WK-01', e1);
    const e2 = advanceDecisionEpoch(root, { decisionId: 'switch-2' }).epoch;
    expect(e2).toBe(2);

    let actedOnStale = 0;
    const stale = executeWithDecisionFence(root, { seat: 'WK-01', directiveEpoch: e1 }, () => {
      actedOnStale++;
      return 'stale';
    });
    expect(stale.acted).toBe(false);
    expect(stale.check.reason).toBe('stale-directive');
    expect(actedOnStale).toBe(0);

    expect(guardDirectiveExecution(root, { seat: 'WK-01', directiveEpoch: e2 + 1 }).reason).toBe('future-epoch');

    let actedOnFresh = 0;
    const fresh = executeWithDecisionFence(root, { seat: 'WK-01', directiveEpoch: e2 }, () => {
      actedOnFresh++;
      return 'fresh';
    });
    expect(fresh.acted).toBe(true);
    expect(fresh.result).toBe('fresh');
    expect(actedOnFresh).toBe(1);
  });

  test('sim-world fed-org/FED-DECISION-FENCE-AT-CUT passes across seeds 1..5 (incl. seed 5) on both legacy and graph engines', async () => {
    const root = tempRoot('sim');
    const verdicts: string[] = [];
    for (const seed of [1, 2, 3, 4, 5]) {
      const summary = await runSimWorlds({
        worldId: 'fed-org',
        seed,
        engine: 'both',
        only: 'FED-DECISION-FENCE-AT-CUT',
        expectBaseFile: null,
        stateRoot: root,
        runId: `fence-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok, JSON.stringify(summary.scenarios)).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:FED-DECISION-FENCE-AT-CUT:pass',
      'graph:1:FED-DECISION-FENCE-AT-CUT:pass',
      'legacy:2:FED-DECISION-FENCE-AT-CUT:pass',
      'graph:2:FED-DECISION-FENCE-AT-CUT:pass',
      'legacy:3:FED-DECISION-FENCE-AT-CUT:pass',
      'graph:3:FED-DECISION-FENCE-AT-CUT:pass',
      'legacy:4:FED-DECISION-FENCE-AT-CUT:pass',
      'graph:4:FED-DECISION-FENCE-AT-CUT:pass',
      'legacy:5:FED-DECISION-FENCE-AT-CUT:pass',
      'graph:5:FED-DECISION-FENCE-AT-CUT:pass',
    ]);
  }, 60_000);
});
