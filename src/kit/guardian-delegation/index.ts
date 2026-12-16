// GUARDIAN-DELEGATION-RULE — route single-domain findings to the matching sub as
// prescription rows (owner · due · verify); keep cross-domain, first-seen, sub conflicts,
// budget/irreversible decisions, and outcome verification on the guardian body; take over
// overdue or 2x-failed subs in the same tick with a missing-organ record; raise delegation ratio
// when the guardian's own queue exceeds policy budget.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { appendJsonl, missingOrgansPath, type MissingOrganRow } from '../elan-resident/contract.js';
import type { SubAgentId } from '../../guardian-agent/subagents.js';

export type GuardianSubDomainId =
  | 'pulse'
  | 'lease'
  | 'fuel'
  | 'keys'
  | 'macrophage'
  | 'patrol'
  | 'post'
  | 'host-baseline'
  | 'quartermaster';

export type GuardianKeepReason =
  | 'cross-domain'
  | 'first-seen'
  | 'sub-conflict'
  | 'budget-or-irreversible'
  | 'outcome-verification'
  | 'within-body-budget'
  | 'no-matching-sub'
  | 'sub-takeover';

export interface DelegationSubPolicy {
  readonly id: GuardianSubDomainId;
  readonly name: string;
  readonly dueMin: number;
  readonly verify: string;
  readonly domains: readonly string[];
}

export interface GuardianDelegationPolicy {
  readonly version: number;
  readonly bodyQueueBudget: number;
  readonly maxSubFailures: number;
  readonly defaultDueMin: number;
  readonly subs: readonly DelegationSubPolicy[];
  readonly guardianOnlyReasons: readonly string[];
}

export interface DelegationFinding {
  readonly id: string;
  readonly summary: string;
  /** Declared sub domains touched by this finding (2+ distinct subs => cross-domain). */
  readonly domains: readonly string[];
  readonly verify?: string;
  readonly firstSeen?: boolean;
  readonly conflict?: boolean;
  readonly budgetOrIrreversible?: boolean;
  readonly outcomeVerify?: boolean;
  /** Non-critical finding that can sit on the guardian body when queue <= body_queue_budget,
   *  or delegate to its matching sub when the guardian queue exceeds budget. */
  readonly preferBodyWhenUnderBudget?: boolean;
}

export interface SubPrescriptionRow {
  readonly id: string;
  readonly findingId: string;
  readonly summary: string;
  readonly owner: SubAgentId;
  readonly domains: readonly string[];
  readonly due: string;
  readonly verify: string;
  readonly status: 'delegated' | 'taken-over' | 'completed';
  readonly failures: number;
  readonly createdAt: string;
  readonly takenOverReason?: string;
}

export interface GuardianKeptRow {
  readonly findingId: string;
  readonly owner: 'GUARDIAN';
  readonly reason: GuardianKeepReason;
  readonly matchedSubs: readonly SubAgentId[];
  readonly summary: string;
}

export interface TakeoverRecord {
  readonly prescriptionId: string;
  readonly findingId: string;
  readonly sub: SubAgentId;
  readonly reason: 'due-missed' | 'failed-twice';
  readonly failures: number;
  readonly due: string;
  readonly missingOrgan: MissingOrganRow;
}

export interface DelegationRunOutcome {
  readonly prescriptionId: string;
  readonly ok: boolean;
  readonly why?: string;
}

export interface GuardianDelegationState {
  readonly updatedAt: string;
  readonly activePrescriptions: readonly SubPrescriptionRow[];
  readonly takeovers: readonly TakeoverRecord[];
}

export interface DelegationDecision {
  readonly prescriptions: readonly SubPrescriptionRow[];
  readonly keptByBody: readonly GuardianKeptRow[];
  readonly takeovers: readonly TakeoverRecord[];
  readonly missingOrgans: readonly MissingOrganRow[];
  readonly delegationRatio: number;
  readonly queueExceededBudget: boolean;
}

export const GUARDIAN_DELEGATION_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/guardian-delegation.yaml');

export function guardianDelegationStatePath(stateRoot: string): string {
  return join(stateRoot, 'loop-agents', 'guardian', 'delegation.json');
}

export function guardianDelegationQueuePath(stateRoot: string): string {
  return join(stateRoot, 'loop-agents', 'guardian', 'delegation-queue.json');
}

export function loadGuardianDelegationPolicy(path = GUARDIAN_DELEGATION_POLICY_PATH): GuardianDelegationPolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  if (!raw || raw.version !== 1) throw new Error('guardian-delegation policy: version must be 1');
  const budget = raw.body_queue_budget;
  const maxFailures = raw.max_sub_failures;
  const defaultDue = raw.default_due_min;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0) {
    throw new Error('guardian-delegation policy: body_queue_budget must be a non-negative integer');
  }
  if (typeof maxFailures !== 'number' || !Number.isSafeInteger(maxFailures) || maxFailures <= 0) {
    throw new Error('guardian-delegation policy: max_sub_failures must be a positive integer');
  }
  if (typeof defaultDue !== 'number' || !Number.isSafeInteger(defaultDue) || defaultDue <= 0) {
    throw new Error('guardian-delegation policy: default_due_min must be a positive integer');
  }
  const subsObj = raw.subs as Record<string, Record<string, unknown>> | undefined;
  if (!subsObj || typeof subsObj !== 'object' || Array.isArray(subsObj)) {
    throw new Error('guardian-delegation policy: subs map required');
  }
  const subs: DelegationSubPolicy[] = [];
  for (const [id, entry] of Object.entries(subsObj)) {
    const dueMin = typeof entry?.due_min === 'number' && Number.isSafeInteger(entry.due_min) && entry.due_min > 0 ? entry.due_min : defaultDue;
    const verify = typeof entry?.verify === 'string' && entry.verify.trim() ? entry.verify.trim() : '';
    const name = typeof entry?.name === 'string' && entry.name.trim() ? entry.name.trim() : id;
    const domains = Array.isArray(entry?.domains) ? entry.domains.filter((d): d is string => typeof d === 'string' && d.trim().length > 0) : [];
    if (!verify || domains.length === 0) throw new Error(`guardian-delegation policy: sub ${id} must declare verify and domains`);
    subs.push({ id: id as GuardianSubDomainId, name, dueMin, verify, domains });
  }
  const guardianOnlyReasons = Array.isArray(raw.guardian_only_reasons)
    ? raw.guardian_only_reasons.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    : [];
  return { version: 1, bodyQueueBudget: budget, maxSubFailures: maxFailures, defaultDueMin: defaultDue, subs, guardianOnlyReasons };
}

export function matchSubsForDomains(domains: readonly string[], policy: GuardianDelegationPolicy): DelegationSubPolicy[] {
  const wanted = new Set(domains.map((d) => d.trim().toLowerCase()).filter(Boolean));
  if (wanted.size === 0) return [];
  return policy.subs.filter((sub) => sub.domains.some((d) => wanted.has(d.toLowerCase())));
}

export function planGuardianDelegations(input: {
  readonly now: Date;
  readonly findings: readonly DelegationFinding[];
  readonly bodyQueueCount: number;
  readonly activePrescriptions?: readonly SubPrescriptionRow[];
  readonly outcomes?: readonly DelegationRunOutcome[];
  readonly policy?: GuardianDelegationPolicy;
}): DelegationDecision {
  const policy = input.policy ?? loadGuardianDelegationPolicy();
  const nowMs = input.now.getTime();
  const at = input.now.toISOString();
  const outcomeById = new Map<string, DelegationRunOutcome>();
  for (const outcome of input.outcomes ?? []) outcomeById.set(outcome.prescriptionId, outcome);

  const nextPrescriptions: SubPrescriptionRow[] = [];
  const keptByBody: GuardianKeptRow[] = [];
  const takeovers: TakeoverRecord[] = [];
  const missingOrgans: MissingOrganRow[] = [];
  const activeFindingIds = new Set<string>();

  for (const existing of input.activePrescriptions ?? []) {
    if (existing.status !== 'delegated') continue;
    const outcome = outcomeById.get(existing.id);
    if (outcome?.ok) continue;
    const failures = existing.failures + (outcome && !outcome.ok ? 1 : 0);
    const overdue = nowMs > Date.parse(existing.due);
    if (overdue || failures >= policy.maxSubFailures) {
      const reason: TakeoverRecord['reason'] = failures >= policy.maxSubFailures ? 'failed-twice' : 'due-missed';
      const why = reason === 'failed-twice'
        ? `sub ${existing.owner} failed ${failures}x on ${existing.findingId}${outcome?.why ? `: ${outcome.why}` : ''}`
        : `sub ${existing.owner} missed due ${existing.due} on ${existing.findingId}`;
      const organRow: MissingOrganRow = {
        at,
        agent: 'guardian',
        kpi: 'subs_kpi_breached',
        organ: `sub:${existing.owner}`,
        why,
        source: 'guardian-delegation',
      };
      missingOrgans.push(organRow);
      takeovers.push({
        prescriptionId: existing.id,
        findingId: existing.findingId,
        sub: existing.owner,
        reason,
        failures,
        due: existing.due,
        missingOrgan: organRow,
      });
      nextPrescriptions.push({ ...existing, status: 'taken-over', failures, takenOverReason: reason });
      keptByBody.push({
        findingId: existing.findingId,
        owner: 'GUARDIAN',
        reason: 'sub-takeover',
        matchedSubs: [existing.owner],
        summary: `${existing.summary} (${why})`,
      });
      activeFindingIds.add(existing.findingId);
    } else {
      nextPrescriptions.push({ ...existing, failures });
      activeFindingIds.add(existing.findingId);
    }
  }

  const queueExceededBudget = input.bodyQueueCount > policy.bodyQueueBudget;
  let newlyDelegated = 0;

  for (const finding of input.findings) {
    if (activeFindingIds.has(finding.id)) continue;
    const matched = matchSubsForDomains(finding.domains, policy);
    const matchedIds = matched.map((s) => s.id);
    if (finding.outcomeVerify) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'outcome-verification', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    if (finding.budgetOrIrreversible) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'budget-or-irreversible', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    if (finding.conflict) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'sub-conflict', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    if (finding.firstSeen) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'first-seen', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    if (matched.length > 1) {
      // Edge E1: spanning >= 2 sub domains stays on the guardian body; never split silently.
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'cross-domain', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    if (matched.length === 0) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'no-matching-sub', matchedSubs: [], summary: finding.summary });
      continue;
    }
    if (finding.preferBodyWhenUnderBudget && !queueExceededBudget) {
      keptByBody.push({ findingId: finding.id, owner: 'GUARDIAN', reason: 'within-body-budget', matchedSubs: matchedIds, summary: finding.summary });
      continue;
    }
    const targetSub = matched[0]!;
    const rx: SubPrescriptionRow = {
      id: `rx:${finding.id}`,
      findingId: finding.id,
      summary: finding.summary,
      owner: targetSub.id,
      domains: [...finding.domains],
      due: new Date(nowMs + targetSub.dueMin * 60_000).toISOString(),
      verify: finding.verify?.trim() || targetSub.verify,
      status: 'delegated',
      failures: 0,
      createdAt: at,
    };
    nextPrescriptions.push(rx);
    newlyDelegated += 1;
  }

  const totalFindings = input.findings.length;
  const delegationRatio = totalFindings > 0 ? newlyDelegated / totalFindings : 0;
  return {
    prescriptions: nextPrescriptions,
    keptByBody,
    takeovers,
    missingOrgans,
    delegationRatio,
    queueExceededBudget,
  };
}

export function readGuardianDelegationState(stateRoot: string): GuardianDelegationState | null {
  const path = guardianDelegationStatePath(stateRoot);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as GuardianDelegationState;
  } catch {
    return null;
  }
}

export function reconcileGuardianDelegations(input: {
  readonly stateRoot: string;
  readonly now: Date;
  readonly findings?: readonly DelegationFinding[];
  readonly bodyQueueCount?: number;
  readonly outcomes?: readonly DelegationRunOutcome[];
  readonly policyPath?: string;
}): DelegationDecision {
  const policy = loadGuardianDelegationPolicy(input.policyPath);
  const queuePath = guardianDelegationQueuePath(input.stateRoot);
  let queued: { findings?: readonly DelegationFinding[]; bodyQueueCount?: number; outcomes?: readonly DelegationRunOutcome[] } = {};
  if (existsSync(queuePath)) {
    try {
      queued = JSON.parse(readFileSync(queuePath, 'utf8')) as typeof queued;
    } catch { /* unreadable queue file leaves defaults */ }
  }
  const prevState = readGuardianDelegationState(input.stateRoot);
  const findings = input.findings ?? queued.findings ?? [];
  const outcomes = input.outcomes ?? queued.outcomes ?? [];
  const bodyQueueCount = input.bodyQueueCount ?? queued.bodyQueueCount ?? findings.length;

  const decision = planGuardianDelegations({
    now: input.now,
    findings,
    bodyQueueCount,
    activePrescriptions: prevState?.activePrescriptions ?? [],
    outcomes,
    policy,
  });

  const organFile = missingOrgansPath(input.stateRoot);
  for (const row of decision.missingOrgans) appendJsonl(organFile, row);

  const stateOut: GuardianDelegationState = {
    updatedAt: input.now.toISOString(),
    activePrescriptions: decision.prescriptions,
    takeovers: decision.takeovers,
  };
  const outPath = guardianDelegationStatePath(input.stateRoot);
  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(stateOut, null, 2)}\n`, 'utf8');
  renameSync(tmp, outPath);
  return decision;
}
