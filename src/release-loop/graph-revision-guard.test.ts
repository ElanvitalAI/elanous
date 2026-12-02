// RELEASE-GRAPH-REVISION-GUARD (내부 문서 `RELEASE-CLI-GRAPH-V2` · GAP row 33):
// Verifies append-only graph-revision events, A→B→A distinct revisionId/seq, stale parentRevision
// rejection, shared `(cutSha, graphRevision)` guard, two-phase atomic CAS `branch-owner-transfer`,
// crash recovery (committed / aborted / quarantined), node receipt reuse, and CLI registration.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerReleaseRevisionCommands } from '../cli/release-revision-cli.js';
import {
  assertCutGraphRevisionGuard,
  canReuseCompletedReceipt,
  invalidatedNodes,
  recordGraphRevision,
  recoverPendingBranchTransfer,
  resolveGraphRevisionState,
  revisionLedgerPath,
  transferBranchOwner,
  type BranchOwnerTransferEvent,
} from './graph-revision-guard.js';

const CUT_SHA = '1111111111111111111111111111111111111111';
const REPAIR_A = '2222222222222222222222222222222222222222';
const REPAIR_B = '3333333333333333333333333333333333333333';
const REPAIR_A2 = '4444444444444444444444444444444444444444';
const GRAPH_A = 'aaaa0000aaaa0000aaaa0000aaaa0000aaaa0000';
const GRAPH_B = 'bbbb0000bbbb0000bbbb0000bbbb0000bbbb0000';
const RECIPES_SHA = 'cccc0000cccc0000cccc0000cccc0000cccc0000';
const FIXED_AT = '2026-12-02T06:00:00.000Z';

let runDir: string;

beforeEach(() => {
  runDir = mkdtempSync(join(tmpdir(), 'release-graph-revision-guard-'));
});

afterEach(() => {
  rmSync(runDir, { recursive: true, force: true });
});

describe('RELEASE-GRAPH-REVISION-GUARD: graph-revision ledger, (cutSha, graphRevision) guard, branch-owner-transfer', () => {
  test('A→B→A restoration mints distinct revisionId and strictly monotonic seq, and rejects stale parentRevision', () => {
    const ledger = revisionLedgerPath(runDir, 'rel-0.4.12-run1');
    const rev1 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run1',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: null,
      sourceCommit: REPAIR_A,
      graphSha: GRAPH_A,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/units/pod-reuse-prep.yaml'],
      reason: 'wire cutSha root input',
      approvedBy: 'OP',
      at: FIXED_AT,
    });
    const rev2 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run1',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: rev1.revisionId,
      sourceCommit: REPAIR_B,
      graphSha: GRAPH_B,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/release/release-loop.yaml'],
      reason: 'adjust repair step',
      approvedBy: 'OP',
      at: FIXED_AT,
    });
    // Restore exact graph A content (A→B→A): MUST get a new unique revisionId and next seq.
    const rev3 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run1',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: rev2.revisionId,
      sourceCommit: REPAIR_A2,
      graphSha: GRAPH_A,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/release/release-loop.yaml'],
      reason: 'revert to graph A',
      approvedBy: 'OP',
      at: FIXED_AT,
    });

    expect(rev1.seq).toBe(1);
    expect(rev2.seq).toBe(2);
    expect(rev3.seq).toBe(3);
    expect(rev3.revisionId).not.toBe(rev1.revisionId);
    expect(rev3.revisionId).not.toBe(rev2.revisionId);
    expect(rev3.parentRevision).toBe(rev2.revisionId);

    // Stale parentRevision (pointing back at rev1 instead of rev3) MUST be rejected.
    expect(() =>
      recordGraphRevision(ledger, {
        runId: 'rel-0.4.12-run1',
        version: '0.4.12',
        cutSha: CUT_SHA,
        parentRevision: rev1.revisionId,
        sourceCommit: REPAIR_B,
        graphSha: GRAPH_B,
        recipesSha: RECIPES_SHA,
        changedPaths: ['graphs/release/release-loop.yaml'],
        reason: 'stale fork attempt',
        approvedBy: 'OP',
        at: FIXED_AT,
      }),
    ).toThrow(/stale parentRevision/);

    const resolved = resolveGraphRevisionState(ledger, {
      expectedRunId: 'rel-0.4.12-run1',
      expectedCutSha: CUT_SHA,
    });
    expect(resolved.ok).toBe(true);
    if (resolved.ok) {
      expect(resolved.graphRevision).toEqual({ revisionId: rev3.revisionId, seq: rev3.seq });
      expect(resolved.revisions).toHaveLength(3);
    }
  });

  test('(cutSha, graphRevision) guard accepts matching pair with repair commit descendant and rejects stale pair', () => {
    const ledger = revisionLedgerPath(runDir, 'rel-0.4.12-run2');
    const rev1 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run2',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: null,
      sourceCommit: REPAIR_A,
      graphSha: GRAPH_A,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/units/pod-reuse-prep.yaml'],
      reason: 'repair append without marker commit',
      approvedBy: 'OP',
      at: FIXED_AT,
    });
    const state = resolveGraphRevisionState(ledger, { expectedRunId: 'rel-0.4.12-run2' });

    // Matching pair + descendant repair commit passes.
    expect(
      assertCutGraphRevisionGuard(state, {
        cutSha: CUT_SHA,
        graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
        repairCommit: REPAIR_A,
        isCommitDescendantOfCut: (commit, cut) => commit === REPAIR_A && cut === CUT_SHA,
      }),
    ).toEqual({ ok: true });

    // Stale revision (caller has null or wrong revisionId) is refused.
    const staleRev = assertCutGraphRevisionGuard(state, { cutSha: CUT_SHA, graphRevision: null });
    expect(staleRev.ok).toBe(false);
    expect(staleRev.code).toBe('revision-mismatch');

    // Stale cutSha is refused.
    const staleCut = assertCutGraphRevisionGuard(state, {
      cutSha: '9999999999999999999999999999999999999999',
      graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
    });
    expect(staleCut.ok).toBe(false);
    expect(staleCut.code).toBe('cut-sha-mismatch');
  });

  test('branch-owner-transfer rejects non-OP approval and non-failed prior runs without touching the branch', () => {
    const ledger = revisionLedgerPath(runDir, 'rel-0.4.12-run3');
    const rev1 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run3',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: null,
      sourceCommit: REPAIR_A,
      graphSha: GRAPH_A,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/release/release-loop.yaml'],
      reason: 'init rev',
      approvedBy: 'OP',
      at: FIXED_AT,
    });

    let branchTip = REPAIR_A;
    let casCalls = 0;
    const refDeps = {
      readRef: () => branchTip,
      compareAndSwapRef: (_branch: string, oldTip: string, newTip: string) => {
        casCalls += 1;
        if (branchTip !== oldTip) return false;
        branchTip = newTip;
        return true;
      },
      now: () => FIXED_AT,
    };

    const nonOp = transferBranchOwner(ledger, {
      branch: 'release/0.4.12',
      fromRunId: 'rel-0.4.12-run3',
      toRunId: 'rel-0.4.12-run4',
      fromRunStatus: 'failed',
      cutSha: CUT_SHA,
      graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
      oldTip: REPAIR_A,
      newTip: REPAIR_B,
      approvedBy: 'HAND-AGY-4',
      reason: 'unauthorized attempt',
    }, refDeps);
    expect(nonOp.ok).toBe(false);
    expect(casCalls).toBe(0);
    expect(branchTip).toBe(REPAIR_A);

    const stillRunning = transferBranchOwner(ledger, {
      branch: 'release/0.4.12',
      fromRunId: 'rel-0.4.12-run3',
      toRunId: 'rel-0.4.12-run4',
      fromRunStatus: 'running',
      cutSha: CUT_SHA,
      graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
      oldTip: REPAIR_A,
      newTip: REPAIR_B,
      approvedBy: 'OP',
      reason: 'active run cannot be taken over',
    }, refDeps);
    expect(stillRunning.ok).toBe(false);
    expect(casCalls).toBe(0);
    expect(branchTip).toBe(REPAIR_A);
  });

  test('branch-owner-transfer commits on CAS success and aborts on concurrent tip advance', () => {
    const ledger = revisionLedgerPath(runDir, 'rel-0.4.12-run5');
    const rev1 = recordGraphRevision(ledger, {
      runId: 'rel-0.4.12-run5',
      version: '0.4.12',
      cutSha: CUT_SHA,
      parentRevision: null,
      sourceCommit: REPAIR_A,
      graphSha: GRAPH_A,
      recipesSha: RECIPES_SHA,
      changedPaths: ['graphs/release/release-loop.yaml'],
      reason: 'init rev',
      approvedBy: 'OP',
      at: FIXED_AT,
    });

    // Race case: a concurrent writer advanced branch tip before CAS runs.
    let tip = REPAIR_A2;
    const race = transferBranchOwner(ledger, {
      branch: 'release/0.4.12',
      fromRunId: 'rel-0.4.12-run5',
      toRunId: 'rel-0.4.12-run6',
      fromRunStatus: 'failed',
      cutSha: CUT_SHA,
      graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
      oldTip: REPAIR_A,
      newTip: REPAIR_B,
      approvedBy: 'OP',
      reason: 'adopt failed run',
    }, {
      readRef: () => tip,
      compareAndSwapRef: (_b, expectedOld, nextTip) => {
        if (tip !== expectedOld) return false;
        tip = nextTip;
        return true;
      },
      now: () => FIXED_AT,
    });
    expect(race.ok).toBe(false);
    expect(race.phase).toBe('aborted');
    expect(tip).toBe(REPAIR_A2);

    // Clean CAS: oldTip matches current tip -> prepared + committed, owner shifts to toRunId.
    const ok = transferBranchOwner(ledger, {
      branch: 'release/0.4.12',
      fromRunId: 'rel-0.4.12-run5',
      toRunId: 'rel-0.4.12-run6',
      fromRunStatus: 'failed',
      activeOwnerClaims: ['rel-0.4.12-run5'],
      cutSha: CUT_SHA,
      graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
      oldTip: REPAIR_A2,
      newTip: REPAIR_B,
      approvedBy: 'OP',
      reason: 'adopt failed run after retry',
    }, {
      readRef: () => tip,
      compareAndSwapRef: (_b, expectedOld, nextTip) => {
        if (tip !== expectedOld) return false;
        tip = nextTip;
        return true;
      },
      now: () => FIXED_AT,
    });
    expect(ok.ok).toBe(true);
    expect(ok.phase).toBe('committed');
    expect(tip).toBe(REPAIR_B);

    const state = resolveGraphRevisionState(ledger);
    expect(state.ok).toBe(true);
    if (state.ok) {
      expect(state.branchOwnerRunId).toBe('rel-0.4.12-run6');
      expect(state.pendingTransfer).toBeNull();
    }
  });

  test('crash recovery resolves unfinished prepared transfer to committed, aborted, or quarantined fail-closed', () => {
    const cases: Array<{ observed: string; expectedPhase: 'committed' | 'aborted' | 'quarantined'; expectOk: boolean }> = [
      { observed: REPAIR_B, expectedPhase: 'committed', expectOk: true },
      { observed: REPAIR_A, expectedPhase: 'aborted', expectOk: true },
      { observed: 'dddd0000dddd0000dddd0000dddd0000dddd0000', expectedPhase: 'quarantined', expectOk: false },
    ];

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      const ledger = revisionLedgerPath(runDir, `recover-run-${i}`);
      const rev1 = recordGraphRevision(ledger, {
        runId: `recover-run-${i}`,
        version: '0.4.12',
        cutSha: CUT_SHA,
        parentRevision: null,
        sourceCommit: REPAIR_A,
        graphSha: GRAPH_A,
        recipesSha: RECIPES_SHA,
        changedPaths: ['graphs/release/release-loop.yaml'],
        reason: 'init',
        approvedBy: 'OP',
        at: FIXED_AT,
      });
      const prepared: BranchOwnerTransferEvent = {
        kind: 'branch-owner-transfer',
        branch: 'release/0.4.12',
        fromRunId: `recover-run-${i}`,
        toRunId: `recover-run-${i}-next`,
        cutSha: CUT_SHA,
        graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq },
        oldTip: REPAIR_A,
        newTip: REPAIR_B,
        approvedBy: 'OP',
        reason: 'simulated crash after prepared',
        at: FIXED_AT,
        phase: 'prepared',
      };
      appendFileSync(ledger, `${JSON.stringify(prepared)}\n`, 'utf8');

      // While prepared is unfinished, guard blocks resume.
      const before = resolveGraphRevisionState(ledger);
      expect(assertCutGraphRevisionGuard(before, { cutSha: CUT_SHA, graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq } }).code)
        .toBe('transfer-pending');

      const rec = recoverPendingBranchTransfer(ledger, { readRef: () => c.observed, now: () => FIXED_AT });
      expect(rec.ok).toBe(c.expectOk);
      expect(rec.phase).toBe(c.expectedPhase);

      const after = resolveGraphRevisionState(ledger);
      if (c.expectedPhase === 'quarantined') {
        expect(assertCutGraphRevisionGuard(after, { cutSha: CUT_SHA, graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq } }).code)
          .toBe('branch-quarantined');
      } else {
        expect(assertCutGraphRevisionGuard(after, { cutSha: CUT_SHA, graphRevision: { revisionId: rev1.revisionId, seq: rev1.seq } }).ok)
          .toBe(true);
      }
    }
  });

  test('node receipt reuse preserves unchanged nodes and invalidates only changed nodes + descendants', () => {
    expect(
      canReuseCompletedReceipt(
        { node: 'cut', resolvedInputDigest: 'in-1', nodeSpecDigest: 'spec-1' },
        { node: 'cut', resolvedInputDigest: 'in-1', nodeSpecDigest: 'spec-1' },
      ),
    ).toBe(true);
    expect(
      canReuseCompletedReceipt(
        { node: 'pod-reuse-prep', resolvedInputDigest: 'in-1', nodeSpecDigest: 'spec-1' },
        { node: 'pod-reuse-prep', resolvedInputDigest: 'in-2', nodeSpecDigest: 'spec-1' },
      ),
    ).toBe(false);

    const edges: Array<readonly [string, string]> = [
      ['cut', 'pod-reuse-prep'],
      ['cut', 'notes'],
      ['pod-reuse-prep', 'gate'],
      ['gate', 'publish'],
    ];
    const invalid = invalidatedNodes(edges, ['pod-reuse-prep']);
    expect([...invalid].sort()).toEqual(['gate', 'pod-reuse-prep', 'publish']);
    expect(invalid.has('cut')).toBe(false);
    expect(invalid.has('notes')).toBe(false);
  });

  test('CLI wires `release revision` subcommands (status, record, guard, transfer, recover)', () => {
    const release = new Command('release');
    registerReleaseRevisionCommands(release);
    const revCmd = release.commands.find((c) => c.name() === 'revision');
    expect(revCmd).toBeDefined();
    expect(revCmd!.commands.map((c) => c.name()).sort()).toEqual([
      'guard',
      'record',
      'recover',
      'status',
      'transfer',
    ]);
  });
});
