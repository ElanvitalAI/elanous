import {
  assertGraphToolStartOrQueryOnly,
  isStartOrQueryGraphToolAction,
} from '../../../cli/child-plugin-runtime.js';
import type { DecisionEntry } from '../../../decisions/decision-ledger.js';
import {
  buildGraphApprovalRef,
  classifyA3ResumeState,
  loadGraphApprovalA3Policy,
} from '../../../graph-runner/graph-approval-card.js';
import type { GraphRunState } from '../../../graph-runner/runner.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphApprovalA3ResumeSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadGraphApprovalA3Policy();
  const gName = `approval-a3-s${seed}`;
  const runName = `run-a3-s${seed}`;
  const gateNode = `approve_s${seed}`;
  const state = {
    graphId: gName,
    runId: runName,
    status: 'awaiting-approval',
    path: [`prep_s${seed}`, gateNode],
    nodes: [],
    pending: {
      nodeId: gateNode,
      message: `Approve seed ${seed}`,
    },
  } as unknown as GraphRunState;

  const ref = buildGraphApprovalRef(state, state.pending!);
  const t0 = Date.UTC(2026, 11, seed, 0, 0, 0);
  const baseEntry: DecisionEntry = {
    id: `dec-s${seed}`,
    title: `Seed ${seed} approval`,
    category: 'scope',
    scqa: { s: 'paused', c: 'human decision required' },
    options: [
      { key: 'a', label: '승인', consequence: 'resume' },
      { key: 'b', label: '거절', consequence: 'stop' },
    ],
    recommendation: { skipped: true, reason: 'human' },
    raisedAt: new Date(t0).toISOString(),
    raisedBy: { agent: 'graph-runner' },
    status: 'open',
    refs: [ref],
    history: [],
  };

  // 1. Reminder fires after reminderIntervalMs
  const remind = classifyA3ResumeState({
    state,
    entry: baseEntry,
    nowMs: t0 + policy.reminderIntervalMs,
    reminderCount: 0,
    policy,
  });
  if (remind.kind !== 'awaiting-human-remind') {
    return { ok: false, reason: 'reminder-not-fired', diff: JSON.stringify(remind) };
  }

  // 2. Non-human decision refused fail-closed
  const nonHuman = classifyA3ResumeState({
    state,
    entry: { ...baseEntry, status: 'decided', choice: 'a', decidedBy: { kind: 'auto', agent: 'bot', delegation: 'none' } },
    nowMs: t0 + policy.reminderIntervalMs,
    policy,
  });
  if (nonHuman.kind !== 'refused-non-human') {
    return { ok: false, reason: 'non-human-not-refused', diff: JSON.stringify(nonHuman) };
  }

  // 3. Human approval classifies as resume-approved
  const approved = classifyA3ResumeState({
    state,
    entry: { ...baseEntry, status: 'decided', choice: 'a', decidedBy: { kind: 'human', via: 'cli' } },
    nowMs: t0 + policy.reminderIntervalMs,
    policy,
  });
  if (approved.kind !== 'resume-approved') {
    return { ok: false, reason: 'human-approve-failed', diff: JSON.stringify(approved) };
  }

  // 4. Tool boundary: start/query allowed, approve/resume rejected
  let blockedApprove = false;
  try {
    assertGraphToolStartOrQueryOnly('approve', policy);
  } catch {
    blockedApprove = true;
  }
  if (!isStartOrQueryGraphToolAction('start', policy) || !blockedApprove) {
    return { ok: false, reason: 'tool-boundary-failed', diff: JSON.stringify({ blockedApprove }) };
  }

  ctx.recorder.event('sup:graph-approval-a3-resume', {
    seed,
    remindKind: remind.kind,
    approvedKind: approved.kind,
    blockedApprove,
  });

  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-APPROVAL-A3-RESUME',
    title: 'GRAPH-APPROVAL-A3-RESUME: DecisionLedger reminder, A3 resume classification, non-human refusal, start/query-only tool guard',
    run: runGraphApprovalA3ResumeSim,
  },
];
