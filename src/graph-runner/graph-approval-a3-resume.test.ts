import { describe, expect, test } from 'bun:test';
import {
  assertGraphToolStartOrQueryOnly,
  isStartOrQueryGraphToolAction,
} from '../cli/child-plugin-runtime.js';
import type { DecisionEntry } from '../decisions/decision-ledger.js';
import {
  buildGraphApprovalRef,
  classifyA3ResumeState,
  loadGraphApprovalA3Policy,
  parseGraphApprovalA3Policy,
} from './graph-approval-card.js';
import type { GraphRunState } from './runner.js';

function makePendingRun(graphId: string, runId: string, nodeId: string): GraphRunState {
  return {
    graphId,
    runId,
    status: 'awaiting-approval',
    path: ['prep', nodeId],
    nodes: [],
    pending: {
      nodeId,
      message: 'Confirm release promotion',
      approvalNonce: '11111111-2222-3333-4444-555555555555',
    },
  } as unknown as GraphRunState;
}

function makeLedgerEntry(
  ref: string,
  overrides: Partial<DecisionEntry> = {},
): DecisionEntry {
  return {
    id: 'dec-a3-1',
    title: 'Approval card',
    category: 'publish',
    scqa: { s: 'waiting', c: 'approval needed' },
    options: [
      { key: 'a', label: '승인', consequence: 'continue' },
      { key: 'b', label: '거절', consequence: 'stop' },
    ],
    recommendation: { skipped: true, reason: 'human' },
    raisedAt: new Date(Date.UTC(2026, 11, 1, 0, 0, 0)).toISOString(),
    raisedBy: { agent: 'graph-runner' },
    status: 'open',
    refs: [ref],
    history: [],
    ...overrides,
  };
}

describe('GRAPH-APPROVAL-A3-RESUME (GAP rows 27-28)', () => {
  test('loads declarative policy and enforces start/query-only graph tool boundary', () => {
    const policy = loadGraphApprovalA3Policy();
    expect(Number.isInteger(policy.version)).toBe(true);
    expect(policy.allowedToolVerbs).toEqual(['start', 'status', 'query']);
    expect(() => parseGraphApprovalA3Policy(null)).toThrow();
    expect(() => parseGraphApprovalA3Policy({})).toThrow();

    expect(isStartOrQueryGraphToolAction('start', policy)).toBe(true);
    expect(isStartOrQueryGraphToolAction('status', policy)).toBe(true);
    expect(isStartOrQueryGraphToolAction('query', policy)).toBe(true);
    expect(() => assertGraphToolStartOrQueryOnly('start', policy)).not.toThrow();

    for (const forbidden of ['approve', 'reject', 'decide', 'resume']) {
      expect(isStartOrQueryGraphToolAction(forbidden, policy)).toBe(false);
      expect(() => assertGraphToolStartOrQueryOnly(forbidden, policy)).toThrow(/GRAPH_TOOL_APPROVAL_FORBIDDEN/);
    }
  });

  test('classifies human DecisionLedger approvals/rejections into A3 resume states and blocks non-human actors', () => {
    const policy = loadGraphApprovalA3Policy();
    const state = makePendingRun('release-graph', 'run-a3-1', 'approve-publish');
    const ref = buildGraphApprovalRef(state, state.pending!);
    const baseMs = Date.UTC(2026, 11, 1, 0, 0, 0);

    const approved = classifyA3ResumeState({
      state,
      entry: makeLedgerEntry(ref, { status: 'decided', choice: 'a', decidedBy: { kind: 'human', via: 'cli' } }),
      nowMs: baseMs,
      policy,
    });
    expect(approved).toEqual({ kind: 'resume-approved', decisionId: 'dec-a3-1', outcome: 'approved' });

    const rejected = classifyA3ResumeState({
      state,
      entry: makeLedgerEntry(ref, { status: 'decided', choice: 'b', decidedBy: { kind: 'human', via: 'telegram' } }),
      nowMs: baseMs,
      policy,
    });
    expect(rejected).toEqual({ kind: 'resume-rejected', decisionId: 'dec-a3-1', outcome: 'rejected' });

    const autoRefused = classifyA3ResumeState({
      state,
      entry: makeLedgerEntry(ref, {
        status: 'decided',
        choice: 'a',
        decidedBy: { kind: 'auto', agent: 'helper', delegation: 'none' },
      }),
      nowMs: baseMs,
      policy,
    });
    expect(autoRefused).toEqual({ kind: 'refused-non-human', decisionId: 'dec-a3-1', actorKind: 'auto' });
  });

  test('schedules approval re-notification after reminder interval and marks stale cards expired', () => {
    const policy = loadGraphApprovalA3Policy();
    const state = makePendingRun('release-graph', 'run-a3-2', 'approve-publish');
    const ref = buildGraphApprovalRef(state, state.pending!);
    const raisedMs = Date.UTC(2026, 11, 1, 0, 0, 0);
    const openEntry = makeLedgerEntry(ref, { raisedAt: new Date(raisedMs).toISOString(), status: 'open' });

    // Before reminder interval -> wait
    const wait = classifyA3ResumeState({
      state,
      entry: openEntry,
      nowMs: raisedMs + Math.floor(policy.reminderIntervalMs / 2),
      reminderCount: 0,
      policy,
    });
    expect(wait.kind).toBe('awaiting-human-wait');

    // At reminder interval -> remind
    const remind = classifyA3ResumeState({
      state,
      entry: openEntry,
      nowMs: raisedMs + policy.reminderIntervalMs,
      reminderCount: 0,
      policy,
    });
    expect(remind.kind).toBe('awaiting-human-remind');
    if (remind.kind === 'awaiting-human-remind') {
      expect(remind.nextReminderCount).toBe(1);
    }

    // Past stale window -> expired-stale
    const stale = classifyA3ResumeState({
      state,
      entry: openEntry,
      nowMs: raisedMs + policy.staleApprovalMs,
      reminderCount: 1,
      policy,
    });
    expect(stale.kind).toBe('expired-stale');
  });
});
