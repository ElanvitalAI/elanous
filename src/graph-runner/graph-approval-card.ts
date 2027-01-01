import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { DecisionLedger, type DecisionEntry } from '../decisions/decision-ledger.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { decideGraphApproval, hitlChoiceDecision, type GraphRunState } from './runner.js';

export interface GraphApprovalA3Policy {
  readonly version: number;
  readonly reminderIntervalMs: number;
  readonly maxReminders: number;
  readonly staleApprovalMs: number;
  readonly allowedToolVerbs: readonly string[];
}

export type A3ResumeClassification =
  | { readonly kind: 'resume-approved'; readonly decisionId: string; readonly outcome: string; readonly choiceKey?: string }
  | { readonly kind: 'resume-rejected'; readonly decisionId: string; readonly outcome: string; readonly choiceKey?: string }
  | { readonly kind: 'awaiting-human-remind'; readonly decisionId: string; readonly nextReminderCount: number; readonly elapsedMs: number }
  | { readonly kind: 'awaiting-human-wait'; readonly decisionId: string; readonly remainingMs: number }
  | { readonly kind: 'expired-stale'; readonly decisionId: string; readonly ageMs: number }
  | { readonly kind: 'refused-non-human'; readonly decisionId: string; readonly actorKind: string }
  | { readonly kind: 'not-pending'; readonly reason: string };

const DEFAULT_A3_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-approval-a3-resume.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseGraphApprovalA3Policy(raw: unknown): GraphApprovalA3Policy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0
    || typeof doc.reminder_interval_ms !== 'number' || !Number.isInteger(doc.reminder_interval_ms) || doc.reminder_interval_ms <= 0
    || typeof doc.max_reminders !== 'number' || !Number.isInteger(doc.max_reminders) || doc.max_reminders < 0
    || typeof doc.stale_approval_ms !== 'number' || !Number.isInteger(doc.stale_approval_ms) || doc.stale_approval_ms <= 0
    || !Array.isArray(doc.allowed_tool_verbs) || doc.allowed_tool_verbs.length === 0
    || !doc.allowed_tool_verbs.every((v) => typeof v === 'string' && v.trim().length > 0)
  ) {
    throw new Error('graph-approval-a3-resume policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    reminderIntervalMs: doc.reminder_interval_ms,
    maxReminders: doc.max_reminders,
    staleApprovalMs: doc.stale_approval_ms,
    allowedToolVerbs: Object.freeze(doc.allowed_tool_verbs.map((v) => v.trim().toLowerCase())),
  });
}

let cachedA3Policy: GraphApprovalA3Policy | undefined;

export function loadGraphApprovalA3Policy(
  policyPath: string = DEFAULT_A3_POLICY_PATH,
): GraphApprovalA3Policy {
  if (policyPath === DEFAULT_A3_POLICY_PATH && cachedA3Policy) return cachedA3Policy;
  const parsed = parseGraphApprovalA3Policy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_A3_POLICY_PATH) cachedA3Policy = parsed;
  return parsed;
}

export interface GraphApprovalCardDeps {
  root?: string;
  ledger?: Pick<DecisionLedger, 'list' | 'raise'>;
}

type Pending = NonNullable<GraphRunState['pending']>;
const REF = /^graph-approval:([A-Za-z0-9][A-Za-z0-9._-]*):([A-Za-z0-9][A-Za-z0-9._-]*):([A-Za-z0-9][A-Za-z0-9._-]*):([1-9]\d*)(?::([a-f0-9-]{36}))?$/;

function ledgerFor(deps: GraphApprovalCardDeps, root: string): Pick<DecisionLedger, 'list' | 'raise'> {
  return deps.ledger ?? new DecisionLedger({ stateDir: root });
}

function observation(event: 'raised' | 'dedup' | 'applied' | 'skipped', state: Pick<GraphRunState, 'graphId' | 'runId'> & { nodeId: string }, decisionId?: string, outcome?: string, reason?: string): void {
  debug.log('graph.approval-card', event, { graphId: state.graphId, runId: state.runId, nodeId: state.nodeId, decisionId, outcome, ...(reason ? { reason } : {}) });
}

export function raiseApprovalCard(state: GraphRunState, pending: Pending, deps: GraphApprovalCardDeps = {}): DecisionEntry | undefined {
  const root = deps.root ?? effectiveInstanceRoot();
  const nodeId = pending.nodeId;
  const identity = { graphId: state.graphId, runId: state.runId, nodeId };
  const visit = state.path.filter(node => node === nodeId).length;
  if (state.dryRun || state.growthPark || state.status !== 'awaiting-approval' || state.pending?.nodeId !== nodeId ||
      state.pending.decision || state.path.at(-1) !== nodeId || visit < 1 ||
      existsSync(`${join(root, 'graph-runs', state.graphId, `${state.runId}.json`)}.${state.path.length}.decision.json`)) {
    observation('skipped', identity);
    return undefined;
  }
  const ref = `graph-approval:${state.graphId}:${state.runId}:${nodeId}:${visit}${pending.approvalNonce ? `:${pending.approvalNonce}` : ''}`;
  const ledger = ledgerFor(deps, root);
  const existing = ledger.list({ status: 'all' }).find(entry => entry.refs?.includes(ref));
  if (existing) {
    observation('dedup', identity, existing.id, existing.choice);
    return existing;
  }
  const publish = state.graphId === 'release-loop' && nodeId === 'approve-publish';
  const firstLine = pending.message.split(/\r?\n/, 1)[0]?.trim();
  const version = state.input && typeof state.input === 'object' && 'version' in state.input && typeof state.input.version === 'string'
    ? state.input.version : state.runId;
  const title = publish && firstLine ? firstLine : `${state.graphId} ${version} — ${nodeId} 승인`;
  const entry = ledger.raise({ title, category: publish ? 'publish' : 'scope',
    scqa: { s: `${state.graphId} / ${state.runId} 런이 ${nodeId} 승인에서 대기 중이다.`, c: pending.message.slice(0, 220) || '승인 대기 중이다.' },
    // N-way HITL (3+ declared options): one ledger letter per option, in declared order; yes/no cards are unchanged.
    options: pending.choices?.length ? pending.choices.map((option, index) => ({ key: String.fromCharCode(97 + index), label: option.key,
      consequence: `${nodeId} → ${option.exit}${option.default === true ? ' (거절로 기록)' : ''}`, ...(hitlChoiceDecision(option) === 'rejected' ? { refuses: true as const } : {}) }))
      : [{ key: 'a', label: '승인', consequence: `${nodeId} 승인 후 런을 계속할 수 있다` },
        { key: 'b', label: '거절', consequence: `${nodeId} 거절로 기록한다`, refuses: true }],
    recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: 'graph-runner' }, refs: [ref] });
  observation('raised', identity, entry.id);
  return entry;
}

/** A card answer only claims the same pending visit; runner owns the atomic decision file. */
export function applyDecidedApprovals(deps: GraphApprovalCardDeps = {}): number {
  const root = deps.root ?? effectiveInstanceRoot();
  let applied = 0;
  for (const entry of ledgerFor(deps, root).list({ status: 'decided' })) {
    for (const ref of entry.refs ?? []) {
      const match = REF.exec(ref);
      if (!match) continue;
      const [, graphId, runId, nodeId, rawVisit, approvalNonce] = match;
      const identity = { graphId: graphId!, runId: runId!, nodeId: nodeId! };
      // One unreadable run must not block every later card (L11 review round 1 should-fix).
      try { if (applyOne(entry, identity, Number(rawVisit), root, approvalNonce)) applied++; }
      catch (error) {
        observation('skipped', identity, entry.id, entry.choice, error instanceof Error ? error.message : String(error));
      }
    }
  }
  return applied;
}

function applyOne(entry: DecisionEntry, identity: { graphId: string; runId: string; nodeId: string }, visit: number, root: string, approvalNonce?: string): boolean {
  const { graphId, runId, nodeId } = identity;
  // Graph approvals gate irreversible steps (publish) — only a person's answer approves or rejects, never a delegated auto decision.
  if (typeof entry.choice !== 'string' || !/^[a-i]$/.test(entry.choice) || entry.decidedBy?.kind !== 'human' || !Number.isSafeInteger(visit)) {
    observation('skipped', identity, entry.id, entry.choice);
    return false;
  }
  const statePath = join(root, 'graph-runs', graphId, `${runId}.json`);
  let state: GraphRunState;
  try { state = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    observation('skipped', identity, entry.id, entry.choice);
    return false;
  }
  if (state.graphId !== graphId || state.runId !== runId || state.dryRun || state.growthPark || state.status !== 'awaiting-approval' ||
      !state.pending || state.pending.nodeId !== nodeId || state.pending.decision || state.path.at(-1) !== nodeId ||
      state.pending.approvalNonce !== approvalNonce ||
      state.path.filter(node => node === nodeId).length !== visit ||
      existsSync(`${statePath}.${state.path.length}.decision.json`)) {
    observation('skipped', identity, entry.id, entry.choice);
    return false;
  }
  const choices = state.pending.choices;
  const option = choices ? choices[entry.choice.charCodeAt(0) - 97] : undefined;
  if (choices ? !option : entry.choice !== 'a' && entry.choice !== 'b') {
    observation('skipped', identity, entry.id, entry.choice, choices ? 'choice-out-of-range' : undefined);
    return false;
  }
  const outcome = option ? hitlChoiceDecision(option) : entry.choice === 'a' ? 'approved' : 'rejected';
  try { decideGraphApproval(graphId, runId, outcome, `owner:${entry.decidedBy!.kind}`, root,
    { nodeId, visit: visit }, option?.key); }
  catch (error) {
    // A CLI approver (or another notifier) may win the atomic hard-link claim.
    // A resumed run may also have left this visit before the writer reads it.
    const current = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState;
    if (!existsSync(`${statePath}.${state.path.length}.decision.json`) &&
        current.status === 'awaiting-approval' && current.pending?.nodeId === nodeId && !current.pending.decision &&
        current.path.at(-1) === nodeId && current.path.filter(node => node === nodeId).length === visit) throw error;
    observation('skipped', identity, entry.id, outcome);
    return false;
  }
  observation('applied', identity, entry.id, outcome);
  return true;
}

/** Build the canonical DecisionLedger ref tying a graph approval card to one pending visit. */
export function buildGraphApprovalRef(state: Pick<GraphRunState, 'graphId' | 'runId' | 'path'>, pending: Pending): string {
  const visit = state.path.filter((node) => node === pending.nodeId).length;
  return `graph-approval:${state.graphId}:${state.runId}:${pending.nodeId}:${visit}${pending.approvalNonce ? `:${pending.approvalNonce}` : ''}`;
}

/** GRAPH-APPROVAL-A3-RESUME (GAP rows 27-28): classify an awaiting-approval run against its DecisionLedger event
 *  into A3 resume, reminder, wait, stale-expiry, or fail-closed non-human refusal. */
export function classifyA3ResumeState(params: {
  readonly state: GraphRunState;
  readonly entry?: DecisionEntry;
  readonly nowMs: number;
  readonly lastNotifiedAtMs?: number;
  readonly reminderCount?: number;
  readonly policy?: GraphApprovalA3Policy;
}): A3ResumeClassification {
  const { state, entry, nowMs } = params;
  const policy = params.policy ?? loadGraphApprovalA3Policy();

  if (state.status !== 'awaiting-approval' || !state.pending || state.pending.decision) {
    return { kind: 'not-pending', reason: `status=${state.status}` };
  }
  if (!entry) {
    return { kind: 'not-pending', reason: 'missing-ledger-entry' };
  }
  const expectedRef = buildGraphApprovalRef(state, state.pending);
  if (!entry.refs?.includes(expectedRef)) {
    return { kind: 'not-pending', reason: 'ref-mismatch' };
  }

  if (entry.status === 'withdrawn') {
    return { kind: 'resume-rejected', decisionId: entry.id, outcome: 'rejected' };
  }

  if (entry.status === 'decided') {
    if (entry.decidedBy?.kind !== 'human') {
      return {
        kind: 'refused-non-human',
        decisionId: entry.id,
        actorKind: entry.decidedBy?.kind ?? 'unknown',
      };
    }
    if (typeof entry.choice !== 'string' || !/^[a-i]$/.test(entry.choice)) {
      return { kind: 'not-pending', reason: 'invalid-choice' };
    }
    const choices = state.pending.choices;
    const option = choices ? choices[entry.choice.charCodeAt(0) - 97] : undefined;
    if (choices && !option) {
      return { kind: 'not-pending', reason: 'choice-out-of-range' };
    }
    const outcome = option ? hitlChoiceDecision(option) : entry.choice === 'a' ? 'approved' : 'rejected';
    const isRejected = outcome === 'rejected' || option?.default === true;
    return isRejected
      ? { kind: 'resume-rejected', decisionId: entry.id, outcome, ...(option ? { choiceKey: option.key } : {}) }
      : { kind: 'resume-approved', decisionId: entry.id, outcome, ...(option ? { choiceKey: option.key } : {}) };
  }

  // Open ledger card: check staleness, then reminder cadence
  const raisedAtMs = entry.raisedAt ? Date.parse(entry.raisedAt) : nowMs;
  const baseRaisedMs = Number.isFinite(raisedAtMs) ? raisedAtMs : nowMs;
  const ageMs = Math.max(0, nowMs - baseRaisedMs);
  if (ageMs >= policy.staleApprovalMs) {
    return { kind: 'expired-stale', decisionId: entry.id, ageMs };
  }

  const reminderCount = params.reminderCount ?? 0;
  const lastRefMs = params.lastNotifiedAtMs ?? baseRaisedMs;
  const elapsedMs = Math.max(0, nowMs - lastRefMs);
  if (elapsedMs >= policy.reminderIntervalMs && reminderCount < policy.maxReminders) {
    debug.log('graph.approval-card', 'reminded', {
      graphId: state.graphId,
      runId: state.runId,
      nodeId: state.pending.nodeId,
      decisionId: entry.id,
      nextReminderCount: reminderCount + 1,
      elapsedMs,
    });
    return {
      kind: 'awaiting-human-remind',
      decisionId: entry.id,
      nextReminderCount: reminderCount + 1,
      elapsedMs,
    };
  }

  return {
    kind: 'awaiting-human-wait',
    decisionId: entry.id,
    remainingMs: Math.max(0, policy.reminderIntervalMs - elapsedMs),
  };
}
