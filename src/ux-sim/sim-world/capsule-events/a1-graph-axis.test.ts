// CAPSULE-A1-GRAPH-AXIS-FU (#39534 / JUD-B #128362):
// Independent-literal parity & negative-control tests comparing the synthetic A1 GraphRun
// judgment row from runCoreTurn against the real runGraph(...) judgment log.

import { describe, expect, test } from 'bun:test';
import { compareA1GraphAxisJudgment, runA1GraphAxisParityCheck } from './a1-graph-axis.js';

describe('CAPSULE-A1-GRAPH-AXIS-FU — synthetic vs real graph run judgment log parity', () => {
  test('real runGraph judgment row matches synthetic core-turn GraphRun row at default cap (10000ms)', async () => {
    // Independent literal 10000 (JUD-B #127560 doctrine: never imported from product constant).
    const res = await runA1GraphAxisParityCheck({
      syncCapMs: 10000,
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 10000,
    });
    expect(res.ok, res.reason ?? 'expected parity').toBe(true);
    expect(res.syntheticRow?.data).toMatchObject({
      sessionId: res.sessionId,
      tool: 'GraphRun',
      kind: 'graph',
      mode: 'sync',
      reason: 'capsule-sync-cap',
      syncCapMs: 10000,
    });
    expect(res.realGraphRow?.data).toMatchObject({
      sessionId: res.sessionId,
      turnId: res.realRunId,
      tool: 'GraphRun',
      kind: 'graph',
      mode: 'sync',
      reason: 'capsule-sync-cap',
      syncCapMs: 10000,
    });
  });

  test('real runGraph honors custom turn.syncCapMs (5000ms) and syncCapMs=0 (sync-cap-zero) identically to core-turn', async () => {
    const custom = await runA1GraphAxisParityCheck({
      syncCapMs: 5000,
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 5000,
    });
    expect(custom.ok, custom.reason ?? 'expected 5000ms parity').toBe(true);

    const zero = await runA1GraphAxisParityCheck({
      syncCapMs: 0,
      expectedMode: 'sync',
      expectedReason: 'sync-cap-zero',
      expectedSyncCapMs: null,
    });
    expect(zero.ok, zero.reason ?? 'expected syncCapMs=0 parity').toBe(true);
  });

  test('negative controls: foreign session, missing real graph row, syncCapMs drift, and mode divergence all fail closed', () => {
    const baseSynthetic = {
      event: 'turn-life:capsule-policy',
      data: { sessionId: 'sess-1', tool: 'GraphRun', kind: 'graph', mode: 'sync', reason: 'capsule-sync-cap', syncCapMs: 10000 },
    };
    const baseReal = {
      event: 'turn-life:capsule-policy',
      data: { sessionId: 'sess-1', turnId: 'run-1', tool: 'GraphRun', kind: 'graph', mode: 'sync', reason: 'capsule-sync-cap', syncCapMs: 10000 },
    };

    // Foreign session rows must be rejected.
    const foreign = compareA1GraphAxisJudgment({
      rows: [
        { ...baseSynthetic, data: { ...baseSynthetic.data, sessionId: 'other-sess' } },
        { ...baseReal, data: { ...baseReal.data, sessionId: 'other-sess' } },
      ],
      sessionId: 'sess-1',
      realRunId: 'run-1',
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 10000,
    });
    expect(foreign.ok).toBe(false);

    // Missing real graph row must fail.
    const missingReal = compareA1GraphAxisJudgment({
      rows: [baseSynthetic],
      sessionId: 'sess-1',
      realRunId: 'run-1',
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 10000,
    });
    expect(missingReal.ok).toBe(false);
    expect(missingReal.reason).toContain('missing real runGraph judgment row');

    // SyncCapMs drift (5000 vs 10000) must fail.
    const capDrift = compareA1GraphAxisJudgment({
      rows: [
        baseSynthetic,
        { ...baseReal, data: { ...baseReal.data, syncCapMs: 5000 } },
      ],
      sessionId: 'sess-1',
      realRunId: 'run-1',
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 10000,
    });
    expect(capDrift.ok).toBe(false);
    expect(capDrift.reason).toContain('syncCapMs mismatch');

    // Mode divergence must fail.
    const modeDrift = compareA1GraphAxisJudgment({
      rows: [
        baseSynthetic,
        { ...baseReal, data: { ...baseReal.data, mode: 'detach' } },
      ],
      sessionId: 'sess-1',
      realRunId: 'run-1',
      expectedMode: 'sync',
      expectedReason: 'capsule-sync-cap',
      expectedSyncCapMs: 10000,
    });
    expect(modeDrift.ok).toBe(false);
    expect(modeDrift.reason).toContain('mode mismatch');
  });
});
