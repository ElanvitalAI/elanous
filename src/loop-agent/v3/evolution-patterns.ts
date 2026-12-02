/**
 * LOOP-AGENT-PATTERNS-ADOPT (0.4.2 P1 · OP · 대표 11-27 21:5x)
 *
 * Adopts three high-leverage loop-agent patterns into v3 (sleep-time memory consolidation ① is
 * managed separately by OP per private design spec):
 *
 *   ② Proposal card 4-verb inbox (LangChain Agent Inbox):
 *      `approve` (승인) · `edit` (수정) · `reply` (답하기) · `ignore` (무시)
 *   ③ Maker ≠ Checker (anti-self-grading bias):
 *      Evolution proposals MUST be verified by a distinct actor AND either a different model or
 *      an independent checker role (`judge-butler` · `human`) before activation.
 *   ④ Falsifiable hypothesis · KPI measurement window · automatic overlay rollback (`rm`):
 *      Every proposal carries a falsifiable KPI hypothesis; activation writes a tracked overlay
 *      file and snapshots the prior policy; KPI regression (or unconfirmed hypothesis at window
 *      close) automatically removes (`unlinkSync`) the overlay and restores the previous policy.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { MINUTE_MS } from '../../kit/kpi/index.js';
import { applyPolicyChange, type AgentCard, type Policy } from '../card.js';
import type { AgentMemory } from '../memory.js';

export const PROPOSAL_INBOX_VERBS = ['approve', 'edit', 'reply', 'ignore'] as const;
export type ProposalInboxVerb = (typeof PROPOSAL_INBOX_VERBS)[number];

export type ProposalStatus =
  | 'open'
  | 'replied'
  | 'ignored'
  | 'active'
  | 'kept'
  | 'rolled-back';

export interface ProposalActor {
  readonly actor: string;
  readonly model?: string;
  readonly role?: string;
}

export interface ProposalOverlaySpec {
  readonly key: string;
  readonly value: unknown;
}

export interface ProposalHypothesis {
  readonly claim: string;
  readonly kpi: string;
  readonly direction: 'at_least' | 'at_most';
  readonly baseline: number;
  readonly expectedDelta: number;
  readonly regressionLimit: number;
  readonly windowMin: number;
  readonly minSamples: number;
}

export interface ProposalVerification {
  readonly status: 'pending' | 'passed' | 'rejected';
  readonly checker?: ProposalActor;
  readonly checkedAt?: string;
  readonly reason?: string;
  readonly evidence?: readonly string[];
}

export interface ProposalInboxEvent {
  readonly at: string;
  readonly verb: ProposalInboxVerb;
  readonly by: string;
  readonly note?: string;
  readonly replyText?: string;
  readonly editedOverlay?: ProposalOverlaySpec;
  readonly editedHypothesis?: Partial<ProposalHypothesis>;
}

export interface ProposalMeasurement {
  readonly at: string;
  readonly value: number;
}

export interface ProposalOutcome {
  readonly at: string;
  readonly verdict: 'kept' | 'rolled-back';
  readonly reason: string;
  readonly measuredAvg: number;
  readonly baseline: number;
  readonly samples: number;
  readonly overlayRemoved: boolean;
}

export interface EvolutionProposalCard {
  readonly id: string;
  readonly agent: string;
  readonly createdAt: string;
  readonly proposer: ProposalActor;
  readonly title: string;
  overlay: ProposalOverlaySpec;
  hypothesis: ProposalHypothesis;
  verification: ProposalVerification;
  status: ProposalStatus;
  inboxHistory: ProposalInboxEvent[];
  appliedAt?: string;
  overlayPath?: string;
  previousPolicy?: Policy;
  measurements: ProposalMeasurement[];
  outcome?: ProposalOutcome;
}

export interface LoopAgentPatternsPolicy {
  readonly verbs: readonly ProposalInboxVerb[];
  readonly maxOpenProposals: number;
  readonly requireDistinctActor: boolean;
  readonly requireDistinctModel: boolean;
  readonly independentCheckerRoles: readonly string[];
  readonly defaultWindowMin: number;
  readonly defaultMinSamples: number;
  readonly maxWindowMin: number;
  readonly autoRollbackOnRegression: boolean;
  readonly autoRollbackOnUnconfirmed: boolean;
}

export const PATTERNS_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/loop-agent-patterns.yaml');

export function parseLoopAgentPatternsPolicy(text: string): LoopAgentPatternsPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || raw.schema !== 'loop-agent-patterns/1') {
    throw new Error('loop-agent-patterns policy: schema must be loop-agent-patterns/1');
  }
  const inbox = (raw.inbox ?? {}) as Record<string, unknown>;
  const mc = (raw.maker_checker ?? {}) as Record<string, unknown>;
  const hyp = (raw.hypothesis ?? {}) as Record<string, unknown>;
  const num = (obj: Record<string, unknown>, key: string, min: number): number => {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) {
      throw new Error(`loop-agent-patterns policy: invalid ${key}`);
    }
    return v;
  };
  const verbs = Array.isArray(inbox.verbs) ? inbox.verbs.map(String) : [];
  if (verbs.length !== PROPOSAL_INBOX_VERBS.length || !PROPOSAL_INBOX_VERBS.every((v) => verbs.includes(v))) {
    throw new Error('loop-agent-patterns policy: inbox.verbs must include approve, edit, reply, ignore');
  }
  const roles = Array.isArray(mc.independent_checker_roles)
    ? mc.independent_checker_roles.map((r) => String(r).trim().toLowerCase()).filter(Boolean)
    : [];
  return {
    verbs: [...PROPOSAL_INBOX_VERBS],
    maxOpenProposals: num(inbox, 'max_open_proposals', 1),
    requireDistinctActor: mc.require_distinct_actor !== false,
    requireDistinctModel: mc.require_distinct_model !== false,
    independentCheckerRoles: roles,
    defaultWindowMin: num(hyp, 'default_window_min', 1),
    defaultMinSamples: num(hyp, 'default_min_samples', 1),
    maxWindowMin: num(hyp, 'max_window_min', 1),
    autoRollbackOnRegression: hyp.auto_rollback_on_regression !== false,
    autoRollbackOnUnconfirmed: hyp.auto_rollback_on_unconfirmed !== false,
  };
}

export function loadLoopAgentPatternsPolicy(path = PATTERNS_POLICY_PATH): LoopAgentPatternsPolicy {
  return parseLoopAgentPatternsPolicy(readFileSync(path, 'utf8'));
}

// ── Store (<agentHome>/v3/proposals.json + <agentHome>/v3/overlays/<id>.json) ────────────────────────────────────────

export interface EvolutionProposalStore {
  readonly root: string;
  readonly overlaysDir: string;
  list(): EvolutionProposalCard[];
  get(id: string): EvolutionProposalCard | null;
  saveAll(cards: readonly EvolutionProposalCard[]): void;
  overlayFilePath(id: string): string;
}

const atomicWrite = (path: string, text: string): void => {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
};

export function fileEvolutionProposalStore(agentHome: string): EvolutionProposalStore {
  const root = join(agentHome, 'v3');
  const overlaysDir = join(root, 'overlays');
  const filePath = join(root, 'proposals.json');
  const ensure = () => mkdirSync(root, { recursive: true });
  const list = (): EvolutionProposalCard[] => {
    if (!existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as EvolutionProposalCard[]) : [];
    } catch {
      return [];
    }
  };
  return {
    root,
    overlaysDir,
    list,
    get(id) {
      return list().find((c) => c.id === id) ?? null;
    },
    saveAll(cards) {
      ensure();
      atomicWrite(filePath, `${JSON.stringify(cards, null, 2)}\n`);
    },
    overlayFilePath(id) {
      return join(overlaysDir, `${id.replace(/[^A-Za-z0-9._-]+/gu, '_')}.json`);
    },
  };
}

// ── ④ Falsifiable hypothesis validation ──────────────────────────────────────────────────────────────────────────────

export function validateHypothesis(
  hyp: Partial<ProposalHypothesis> | undefined,
  policy: LoopAgentPatternsPolicy,
): { ok: true; hypothesis: ProposalHypothesis } | { ok: false; why: string } {
  if (!hyp || typeof hyp !== 'object') return { ok: false, why: 'hypothesis is required for evolution proposals' };
  const claim = typeof hyp.claim === 'string' ? hyp.claim.trim() : '';
  const kpi = typeof hyp.kpi === 'string' ? hyp.kpi.trim() : '';
  if (!claim) return { ok: false, why: 'hypothesis.claim must be a non-empty falsifiable statement' };
  if (!kpi) return { ok: false, why: 'hypothesis.kpi must name the measured KPI' };
  if (hyp.direction !== 'at_least' && hyp.direction !== 'at_most') {
    return { ok: false, why: 'hypothesis.direction must be at_least or at_most' };
  }
  if (typeof hyp.baseline !== 'number' || !Number.isFinite(hyp.baseline)) {
    return { ok: false, why: 'hypothesis.baseline must be a finite number' };
  }
  if (typeof hyp.expectedDelta !== 'number' || !Number.isFinite(hyp.expectedDelta) || hyp.expectedDelta <= 0) {
    return { ok: false, why: 'hypothesis.expectedDelta must be a positive number' };
  }
  const regressionLimit = hyp.regressionLimit ?? 0;
  if (typeof regressionLimit !== 'number' || !Number.isFinite(regressionLimit) || regressionLimit < 0) {
    return { ok: false, why: 'hypothesis.regressionLimit must be >= 0' };
  }
  const windowMin = hyp.windowMin ?? policy.defaultWindowMin;
  if (typeof windowMin !== 'number' || !Number.isFinite(windowMin) || windowMin <= 0 || windowMin > policy.maxWindowMin) {
    return { ok: false, why: `hypothesis.windowMin must be in (0, ${policy.maxWindowMin}]` };
  }
  const minSamples = hyp.minSamples ?? policy.defaultMinSamples;
  if (typeof minSamples !== 'number' || !Number.isInteger(minSamples) || minSamples < 1) {
    return { ok: false, why: 'hypothesis.minSamples must be a positive integer' };
  }
  return {
    ok: true,
    hypothesis: {
      claim,
      kpi,
      direction: hyp.direction,
      baseline: hyp.baseline,
      expectedDelta: hyp.expectedDelta,
      regressionLimit,
      windowMin,
      minSamples,
    },
  };
}

// ── ③ Maker ≠ Checker separation ─────────────────────────────────────────────────────────────────────────────────────

const norm = (s: string | undefined): string => (s ?? '').trim().toLowerCase();

export function assertDistinctMakerChecker(
  proposer: ProposalActor,
  checker: ProposalActor,
  policy: LoopAgentPatternsPolicy,
): { ok: true; basis: 'independent-role' | 'distinct-model' | 'distinct-actor' } | { ok: false; why: string } {
  const proposerActor = norm(proposer.actor);
  const checkerActor = norm(checker.actor);
  if (!checkerActor) return { ok: false, why: 'checker.actor is required' };
  if (policy.requireDistinctActor && proposerActor && proposerActor === checkerActor) {
    return { ok: false, why: `self-verification forbidden: proposer (${proposer.actor}) cannot verify its own proposal` };
  }
  const checkerRole = norm(checker.role);
  if (checkerRole && policy.independentCheckerRoles.includes(checkerRole)) {
    return { ok: true, basis: 'independent-role' };
  }
  const proposerModel = norm(proposer.model);
  const checkerModel = norm(checker.model);
  if (policy.requireDistinctModel) {
    if (!checkerModel) {
      return {
        ok: false,
        why: `checker must declare a distinct model or an independent checker role (${policy.independentCheckerRoles.join('|')})`,
      };
    }
    if (proposerModel && proposerModel === checkerModel) {
      return {
        ok: false,
        why: `same-model self-grading bias blocked: proposer model (${proposer.model}) === checker model (${checker.model})`,
      };
    }
    return { ok: true, basis: 'distinct-model' };
  }
  return { ok: true, basis: 'distinct-actor' };
}

// ── Create & Verify ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface CreateProposalInput {
  readonly agent: string;
  readonly card: AgentCard;
  readonly currentPolicy: Policy;
  readonly proposer: ProposalActor;
  readonly title: string;
  readonly overlay: ProposalOverlaySpec;
  readonly hypothesis: Partial<ProposalHypothesis>;
  readonly now?: Date;
}

export function createEvolutionProposal(
  store: EvolutionProposalStore,
  input: CreateProposalInput,
  policy: LoopAgentPatternsPolicy = loadLoopAgentPatternsPolicy(),
): { ok: true; proposal: EvolutionProposalCard } | { ok: false; why: string } {
  const title = input.title.trim();
  if (!title) return { ok: false, why: 'proposal title is required' };
  if (!input.proposer.actor.trim()) return { ok: false, why: 'proposer.actor is required' };

  const checkedHyp = validateHypothesis(input.hypothesis, policy);
  if (!checkedHyp.ok) return checkedHyp;

  const dryApply = applyPolicyChange(input.card, input.currentPolicy, input.overlay.key, input.overlay.value);
  if (!dryApply.ok) return { ok: false, why: `invalid overlay: ${dryApply.why}` };

  const cards = store.list();
  const openCount = cards.filter((c) => c.status === 'open' || c.status === 'replied').length;
  if (openCount >= policy.maxOpenProposals) {
    return { ok: false, why: `open proposal cap reached (${openCount}/${policy.maxOpenProposals})` };
  }

  const nextNum = cards.reduce((m, c) => {
    const n = /^EP-(\d+)$/u.exec(c.id);
    return n ? Math.max(m, Number(n[1])) : m;
  }, 0) + 1;

  const proposal: EvolutionProposalCard = {
    id: `EP-${nextNum}`,
    agent: input.agent,
    createdAt: (input.now ?? new Date()).toISOString(),
    proposer: {
      actor: input.proposer.actor.trim(),
      ...(input.proposer.model ? { model: input.proposer.model.trim() } : {}),
      ...(input.proposer.role ? { role: input.proposer.role.trim() } : {}),
    },
    title,
    overlay: { key: input.overlay.key, value: input.overlay.value },
    hypothesis: checkedHyp.hypothesis,
    verification: { status: 'pending' },
    status: 'open',
    inboxHistory: [],
    measurements: [],
  };

  store.saveAll([...cards, proposal]);
  return { ok: true, proposal };
}

export function verifyEvolutionProposal(
  store: EvolutionProposalStore,
  proposalId: string,
  input: {
    readonly checker: ProposalActor;
    readonly passed: boolean;
    readonly reason: string;
    readonly evidence?: readonly string[];
    readonly now?: Date;
  },
  policy: LoopAgentPatternsPolicy = loadLoopAgentPatternsPolicy(),
): { ok: true; proposal: EvolutionProposalCard; basis: string } | { ok: false; why: string } {
  const cards = store.list();
  const idx = cards.findIndex((c) => c.id === proposalId);
  if (idx < 0) return { ok: false, why: `proposal ${proposalId} not found` };
  const target = cards[idx]!;
  if (target.status !== 'open' && target.status !== 'replied') {
    return { ok: false, why: `proposal ${proposalId} is ${target.status} (must be open or replied to verify)` };
  }

  const sep = assertDistinctMakerChecker(target.proposer, input.checker, policy);
  if (!sep.ok) return sep;

  const updated: EvolutionProposalCard = {
    ...target,
    verification: {
      status: input.passed ? 'passed' : 'rejected',
      checker: {
        actor: input.checker.actor.trim(),
        ...(input.checker.model ? { model: input.checker.model.trim() } : {}),
        ...(input.checker.role ? { role: input.checker.role.trim() } : {}),
      },
      checkedAt: (input.now ?? new Date()).toISOString(),
      reason: input.reason.trim(),
      ...(input.evidence ? { evidence: [...input.evidence] } : {}),
    },
  };

  cards[idx] = updated;
  store.saveAll(cards);
  return { ok: true, proposal: updated, basis: sep.basis };
}

// ── ② 4-verb Inbox (approve · edit · reply · ignore) ─────────────────────────────────────────────────────────────────

export type ProposalInboxAction =
  | { readonly verb: 'approve'; readonly by: string; readonly note?: string }
  | {
      readonly verb: 'edit';
      readonly by: string;
      readonly overlay?: ProposalOverlaySpec;
      readonly hypothesis?: Partial<ProposalHypothesis>;
      readonly applyNow?: boolean;
      readonly note?: string;
    }
  | { readonly verb: 'reply'; readonly by: string; readonly replyText: string }
  | { readonly verb: 'ignore'; readonly by: string; readonly note?: string };

function activateProposalOverlay(
  store: EvolutionProposalStore,
  mem: AgentMemory,
  card: AgentCard,
  proposal: EvolutionProposalCard,
  by: string,
  now: Date,
): { ok: true; updated: EvolutionProposalCard } | { ok: false; why: string } {
  const prevPolicy = mem.policy();
  const applied = applyPolicyChange(card, prevPolicy, proposal.overlay.key, proposal.overlay.value);
  if (!applied.ok) return { ok: false, why: `overlay apply failed: ${applied.why}` };

  mkdirSync(store.overlaysDir, { recursive: true });
  const overlayPath = store.overlayFilePath(proposal.id);
  atomicWrite(
    overlayPath,
    `${JSON.stringify(
      {
        proposalId: proposal.id,
        agent: proposal.agent,
        appliedAt: now.toISOString(),
        appliedBy: by,
        overlay: proposal.overlay,
        hypothesis: proposal.hypothesis,
        previousPolicy: prevPolicy,
      },
      null,
      2,
    )}\n`,
  );

  mem.writePolicy(applied.policy);
  mem.appendCase({
    at: now.toISOString(),
    kind: 'proposal-activate',
    subject: proposal.id,
    why: `${proposal.overlay.key}=${JSON.stringify(proposal.overlay.value)} · hypothesis=${proposal.hypothesis.claim}`,
    decidedBy: by,
    supervisedBy: card.supervisor,
  });

  return {
    ok: true,
    updated: {
      ...proposal,
      status: 'active',
      appliedAt: now.toISOString(),
      overlayPath,
      previousPolicy: prevPolicy,
    },
  };
}

export function decideEvolutionProposal(
  store: EvolutionProposalStore,
  mem: AgentMemory,
  card: AgentCard,
  proposalId: string,
  action: ProposalInboxAction,
  now: Date = new Date(),
  policy: LoopAgentPatternsPolicy = loadLoopAgentPatternsPolicy(),
): { ok: true; proposal: EvolutionProposalCard } | { ok: false; why: string } {
  const cards = store.list();
  const idx = cards.findIndex((c) => c.id === proposalId);
  if (idx < 0) return { ok: false, why: `proposal ${proposalId} not found` };
  const target = cards[idx]!;
  if (target.status !== 'open' && target.status !== 'replied') {
    return { ok: false, why: `proposal ${proposalId} is already ${target.status}` };
  }

  const by = action.by.trim();
  if (!by) return { ok: false, why: 'decision actor (by) is required' };

  if (action.verb === 'reply') {
    const replyText = action.replyText.trim();
    if (!replyText) return { ok: false, why: 'reply requires non-empty replyText' };
    const updated: EvolutionProposalCard = {
      ...target,
      status: 'replied',
      inboxHistory: [...target.inboxHistory, { at: now.toISOString(), verb: 'reply', by, replyText }],
    };
    cards[idx] = updated;
    store.saveAll(cards);
    mem.appendCase({
      at: now.toISOString(),
      kind: 'proposal-reply',
      subject: target.id,
      why: replyText.slice(0, 200),
      decidedBy: by,
      supervisedBy: card.supervisor,
    });
    return { ok: true, proposal: updated };
  }

  if (action.verb === 'ignore') {
    const updated: EvolutionProposalCard = {
      ...target,
      status: 'ignored',
      inboxHistory: [
        ...target.inboxHistory,
        { at: now.toISOString(), verb: 'ignore', by, ...(action.note ? { note: action.note } : {}) },
      ],
    };
    cards[idx] = updated;
    store.saveAll(cards);
    mem.appendCase({
      at: now.toISOString(),
      kind: 'proposal-ignore',
      subject: target.id,
      why: action.note ?? 'ignored via inbox',
      decidedBy: by,
      supervisedBy: card.supervisor,
    });
    return { ok: true, proposal: updated };
  }

  if (action.verb === 'edit') {
    const nextOverlay = action.overlay ?? target.overlay;
    const dryApply = applyPolicyChange(card, mem.policy(), nextOverlay.key, nextOverlay.value);
    if (!dryApply.ok) return { ok: false, why: `edited overlay invalid: ${dryApply.why}` };

    const mergedHyp = action.hypothesis ? { ...target.hypothesis, ...action.hypothesis } : target.hypothesis;
    const checkedHyp = validateHypothesis(mergedHyp, policy);
    if (!checkedHyp.ok) return checkedHyp;

    const edited: EvolutionProposalCard = {
      ...target,
      overlay: nextOverlay,
      hypothesis: checkedHyp.hypothesis,
      // Editing invalidates a prior verification unless the editor itself qualifies as a distinct checker and asks to apply.
      verification: action.applyNow
        ? target.verification
        : { status: 'pending' },
      inboxHistory: [
        ...target.inboxHistory,
        {
          at: now.toISOString(),
          verb: 'edit',
          by,
          ...(action.note ? { note: action.note } : {}),
          ...(action.overlay ? { editedOverlay: action.overlay } : {}),
          ...(action.hypothesis ? { editedHypothesis: action.hypothesis } : {}),
        },
      ],
    };

    if (!action.applyNow) {
      cards[idx] = edited;
      store.saveAll(cards);
      mem.appendCase({
        at: now.toISOString(),
        kind: 'proposal-edit',
        subject: target.id,
        why: `${nextOverlay.key}=${JSON.stringify(nextOverlay.value)} (awaiting re-verification)`,
        decidedBy: by,
        supervisedBy: card.supervisor,
      });
      return { ok: true, proposal: edited };
    }

    // applyNow=true still requires maker ≠ checker verification!
    if (edited.verification.status !== 'passed' || !edited.verification.checker) {
      return { ok: false, why: 'cannot apply edited proposal before maker≠checker verification passes' };
    }
    const sep = assertDistinctMakerChecker(edited.proposer, edited.verification.checker, policy);
    if (!sep.ok) return sep;

    const act = activateProposalOverlay(store, mem, card, edited, by, now);
    if (!act.ok) return act;
    cards[idx] = act.updated;
    store.saveAll(cards);
    return { ok: true, proposal: act.updated };
  }

  // verb === 'approve'
  if (target.verification.status !== 'passed' || !target.verification.checker) {
    return {
      ok: false,
      why: `cannot approve ${target.id}: maker≠checker verification status is ${target.verification.status}`,
    };
  }
  const sep = assertDistinctMakerChecker(target.proposer, target.verification.checker, policy);
  if (!sep.ok) return sep;

  const withEvent: EvolutionProposalCard = {
    ...target,
    inboxHistory: [
      ...target.inboxHistory,
      { at: now.toISOString(), verb: 'approve', by, ...(action.note ? { note: action.note } : {}) },
    ],
  };
  const act = activateProposalOverlay(store, mem, card, withEvent, by, now);
  if (!act.ok) return act;
  cards[idx] = act.updated;
  store.saveAll(cards);
  return { ok: true, proposal: act.updated };
}

// ── ④ KPI Window Measurement & Auto-Rollback (`rm` overlay) ──────────────────────────────────────────────────────────

export interface MeasureProposalsResult {
  readonly evaluated: number;
  readonly kept: readonly string[];
  readonly rolledBack: readonly string[];
  readonly pending: readonly string[];
}

function evaluateWindow(
  hyp: ProposalHypothesis,
  samples: readonly ProposalMeasurement[],
  windowElapsed: boolean,
  policy: LoopAgentPatternsPolicy,
): { verdict: 'pending' | 'kept' | 'rolled-back'; reason: string; avg: number } {
  const avg = samples.reduce((s, r) => s + r.value, 0) / samples.length;
  const enough = samples.length >= hyp.minSamples;
  const regressed =
    hyp.direction === 'at_least'
      ? avg < hyp.baseline - hyp.regressionLimit
      : avg > hyp.baseline + hyp.regressionLimit;
  const confirmed =
    hyp.direction === 'at_least'
      ? avg >= hyp.baseline + hyp.expectedDelta
      : avg <= hyp.baseline - hyp.expectedDelta;

  if (enough && regressed && policy.autoRollbackOnRegression) {
    return {
      verdict: 'rolled-back',
      reason: `KPI ${hyp.kpi} regressed (avg ${avg.toFixed(2)} vs baseline ${hyp.baseline}, limit ${hyp.regressionLimit})`,
      avg,
    };
  }
  if (!windowElapsed) {
    return { verdict: 'pending', reason: `measuring (${samples.length}/${hyp.minSamples} samples)`, avg };
  }
  if (enough && confirmed) {
    return {
      verdict: 'kept',
      reason: `hypothesis confirmed: KPI ${hyp.kpi} avg ${avg.toFixed(2)} met expectedDelta ${hyp.expectedDelta} from baseline ${hyp.baseline}`,
      avg,
    };
  }
  if (policy.autoRollbackOnUnconfirmed) {
    return {
      verdict: 'rolled-back',
      reason: enough
        ? `hypothesis falsified at window close: KPI ${hyp.kpi} avg ${avg.toFixed(2)} did not achieve expectedDelta ${hyp.expectedDelta} from baseline ${hyp.baseline}`
        : `insufficient KPI samples at window close (${samples.length}/${hyp.minSamples})`,
      avg,
    };
  }
  return { verdict: 'kept', reason: 'window closed without regression', avg };
}

export function measureActiveProposals(
  store: EvolutionProposalStore,
  mem: AgentMemory,
  card: AgentCard,
  kpiReadings: Readonly<Record<string, number | null>>,
  now: Date = new Date(),
  policy: LoopAgentPatternsPolicy = loadLoopAgentPatternsPolicy(),
): MeasureProposalsResult {
  const cards = store.list();
  const kept: string[] = [];
  const rolledBack: string[] = [];
  const pending: string[] = [];
  let evaluated = 0;
  let dirty = false;

  for (let i = 0; i < cards.length; i += 1) {
    const p = cards[i]!;
    if (p.status !== 'active') continue;
    evaluated += 1;

    const raw = kpiReadings[p.hypothesis.kpi];
    const measurements =
      typeof raw === 'number' && Number.isFinite(raw)
        ? [...p.measurements, { at: now.toISOString(), value: raw }]
        : p.measurements;
    if (measurements !== p.measurements) dirty = true;

    const appliedMs = p.appliedAt ? Date.parse(p.appliedAt) : now.getTime();
    const windowElapsed = now.getTime() - appliedMs >= p.hypothesis.windowMin * MINUTE_MS;

    if (measurements.length === 0) {
      if (!windowElapsed) {
        pending.push(p.id);
        continue;
      }
      // Window elapsed with 0 samples -> falsified/unconfirmed rollback
      let overlayRemoved = false;
      if (p.overlayPath && existsSync(p.overlayPath)) {
        unlinkSync(p.overlayPath);
        overlayRemoved = true;
      }
      if (p.previousPolicy) mem.writePolicy(p.previousPolicy);
      const outcome: ProposalOutcome = {
        at: now.toISOString(),
        verdict: 'rolled-back',
        reason: `0 KPI samples for ${p.hypothesis.kpi} during ${p.hypothesis.windowMin}m window`,
        measuredAvg: p.hypothesis.baseline,
        baseline: p.hypothesis.baseline,
        samples: 0,
        overlayRemoved,
      };
      cards[i] = { ...p, status: 'rolled-back', measurements, outcome };
      rolledBack.push(p.id);
      dirty = true;
      mem.appendCase({
        at: now.toISOString(),
        kind: 'proposal-rollback',
        subject: p.id,
        why: outcome.reason,
        decidedBy: 'auto-rollback',
        supervisedBy: card.supervisor,
      });
      continue;
    }

    const res = evaluateWindow(p.hypothesis, measurements, windowElapsed, policy);
    if (res.verdict === 'pending') {
      cards[i] = { ...p, measurements };
      pending.push(p.id);
      continue;
    }

    dirty = true;
    if (res.verdict === 'rolled-back') {
      let overlayRemoved = false;
      if (p.overlayPath && existsSync(p.overlayPath)) {
        unlinkSync(p.overlayPath);
        overlayRemoved = true;
      }
      if (p.previousPolicy) mem.writePolicy(p.previousPolicy);
      const outcome: ProposalOutcome = {
        at: now.toISOString(),
        verdict: 'rolled-back',
        reason: res.reason,
        measuredAvg: res.avg,
        baseline: p.hypothesis.baseline,
        samples: measurements.length,
        overlayRemoved,
      };
      cards[i] = { ...p, status: 'rolled-back', measurements, outcome };
      rolledBack.push(p.id);
      mem.appendCase({
        at: now.toISOString(),
        kind: 'proposal-rollback',
        subject: p.id,
        why: `${res.reason} (overlay removed=${overlayRemoved})`,
        decidedBy: 'auto-rollback',
        supervisedBy: card.supervisor,
      });
    } else {
      const outcome: ProposalOutcome = {
        at: now.toISOString(),
        verdict: 'kept',
        reason: res.reason,
        measuredAvg: res.avg,
        baseline: p.hypothesis.baseline,
        samples: measurements.length,
        overlayRemoved: false,
      };
      cards[i] = { ...p, status: 'kept', measurements, outcome };
      kept.push(p.id);
      mem.appendCase({
        at: now.toISOString(),
        kind: 'proposal-kept',
        subject: p.id,
        why: res.reason,
        decidedBy: 'hypothesis-check',
        supervisedBy: card.supervisor,
      });
    }
  }

  if (dirty) store.saveAll(cards);
  return { evaluated, kept, rolledBack, pending };
}
