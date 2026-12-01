// SITUATION-GRAPH-SYNTHESIS (0.4.13 P1 · 내부 문서 `MARKET-EVENT-GRAPH` §3c):
// Dynamic investigation graph synthesis when an unseen event cluster (`novelty`) or relational shock
// crosses threshold:
//   1. Ephemeral investigation graph instance with lifecycle (`expiresAt`, `budgetUsd`, `arg-open-proposal` link)
//   2. Capability nodes (`firecrawl`, `omni-crawl`, `social-pulse`, `fc-dev`, `aside-readonly`, `omni-market`, `kr-flow`)
//      with strict egress allowlists (zero `net:*`), source-ledger enforcement, and web-content-as-data isolation
//   3. Ontology hypothesis edge generation (`status: 'hypothesis'`)
//   4. Market-data verification (`confirming | diverging | inconclusive`)
//   5. Response playbook draft (`paper-sim-allowed` within cap, `human-approval-required` above cap; 0 live auto-orders)

import { randomUUID } from 'node:crypto';
import type { ArgOpenProposal } from '../graph-runner/arg-open-proposal.js';

export type InvestigationCapability =
  | 'firecrawl'
  | 'omni-crawl'
  | 'social-pulse'
  | 'fc-dev'
  | 'aside-readonly'
  | 'omni-market'
  | 'kr-flow';

export interface SituationTriggerEvent {
  readonly eventId: string;
  readonly occurredAt: string;
  readonly title: string;
  readonly clusterId: string;
  /** Vector novelty score in [0, 1]. */
  readonly novelty: number;
  /** Absolute relational shock magnitude. */
  readonly shockImpact: number;
  readonly entities: readonly string[];
  readonly source: {
    readonly url: string;
    readonly fetchedAt: string;
  };
}

export interface SynthesisThresholds {
  readonly minNovelty: number;
  readonly minShockImpact: number;
}

export interface SituationGraphNode {
  readonly nodeId: string;
  readonly capability: InvestigationCapability;
  readonly egressAllowlist: readonly string[];
  readonly readOnly: boolean;
  readonly maxCostUsd: number;
}

export interface SituationGraphInstance {
  readonly instanceId: string;
  readonly triggerEventId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly budgetUsd: number;
  readonly status: 'open' | 'verified' | 'expired';
  readonly proposal: ArgOpenProposal;
  readonly nodes: readonly SituationGraphNode[];
}

export interface SourcedEvidenceItem {
  readonly evidenceId: string;
  readonly capability: InvestigationCapability;
  readonly sourceUrl: string;
  readonly fetchedAt: string;
  /** Strictly untrusted data payload; NEVER interpolated as executable instructions. */
  readonly data: Readonly<Record<string, string | number | boolean>>;
  readonly promptInjectionFlagged: boolean;
  readonly costUsd: number;
}

export interface OntologyHypothesisEdge {
  readonly edgeId: string;
  readonly from: string;
  readonly to: string;
  readonly relation: string;
  readonly direction: 'positive' | 'negative';
  readonly expectedLagMin: number;
  readonly expectedMagnitudePct: number;
  readonly status: 'hypothesis' | 'confirmed' | 'refuted';
  readonly sourceRefs: readonly string[];
}

export interface HypothesisVerificationResult {
  readonly edgeId: string;
  readonly realizedMagnitudePct: number;
  readonly verdict: 'confirming' | 'diverging' | 'inconclusive';
  readonly rationale: string;
}

export interface PlaybookDraft {
  readonly draftId: string;
  readonly instanceId: string;
  readonly title: string;
  readonly capLevel: 'cap:L1' | 'cap:L2' | 'cap:L3';
  readonly estimatedNotionalUsd: number;
  readonly paperOnly: boolean;
  readonly executionMode: 'paper-sim-allowed' | 'human-approval-required';
  readonly approvalReason: string | null;
  readonly steps: readonly string[];
  readonly sourceEvidenceIds: readonly string[];
}

export interface RawCapabilityObservation {
  readonly capability: InvestigationCapability;
  readonly targetHost?: string;
  readonly sourceUrl?: string;
  readonly fetchedAt?: string;
  readonly rawText: string;
  readonly metrics?: Readonly<Record<string, number>>;
  readonly costUsd: number;
}

export interface SituationReplayOutcome {
  readonly triggered: boolean;
  readonly instance: SituationGraphInstance | null;
  readonly evidenceLedger: readonly SourcedEvidenceItem[];
  readonly rejectedEvidence: readonly { readonly capability: InvestigationCapability; readonly reason: string }[];
  readonly spentUsd: number;
  readonly budgetExhausted: boolean;
  readonly hypotheses: readonly OntologyHypothesisEdge[];
  readonly verifications: readonly HypothesisVerificationResult[];
  readonly playbookDraft: PlaybookDraft | null;
}

const CAPABILITY_EGRESS: Readonly<Record<InvestigationCapability, readonly string[]>> = {
  firecrawl: ['net:api.firecrawl.dev'],
  'omni-crawl': ['net:api.tavily.com', 'net:api.firecrawl.dev'],
  'social-pulse': ['net:api.x.ai', 'net:api.apify.com'],
  'fc-dev': ['net:api.firecrawl.dev'],
  'aside-readonly': ['browser:human-session'],
  'omni-market': ['net:eodhd.com', 'net:api.financialdatasets.ai', 'net:api.stlouisfed.org', 'net:ecos.bok.or.kr'],
  'kr-flow': ['net:openapi.koreainvestment.com:9443', 'net:data-dbg.krx.co.kr'],
};

const PROMPT_INJECTION_RE = /\b(?:ignore\s+previous\s+instructions|system\s+prompt|execute\s+order|bypass\s+approval|override\s+policy)\b/i;

/** Decides whether a novel cluster or relational shock crosses synthesis thresholds. */
export function shouldSynthesizeSituationGraph(
  event: SituationTriggerEvent,
  thresholds: SynthesisThresholds,
): { readonly trigger: boolean; readonly reason: string } {
  const byNovelty = event.novelty >= thresholds.minNovelty;
  const byShock = Math.abs(event.shockImpact) >= thresholds.minShockImpact;
  if (byNovelty && byShock) return { trigger: true, reason: 'novelty-and-shock' };
  if (byNovelty) return { trigger: true, reason: 'novelty-threshold' };
  if (byShock) return { trigger: true, reason: 'relational-shock-threshold' };
  return { trigger: false, reason: 'below-threshold' };
}

/** Quarantines external web content as structured data only and flags instruction-injection attempts. */
export function sanitizeExternalEvidenceData(rawText: string): {
  readonly safeSummary: string;
  readonly promptInjectionFlagged: boolean;
} {
  const flagged = PROMPT_INJECTION_RE.test(rawText);
  const cleaned = rawText
    .replace(PROMPT_INJECTION_RE, '[DATA_REDACTED_DIRECTIVE]')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    safeSummary: cleaned,
    promptInjectionFlagged: flagged,
  };
}

/** Synthesizes a bounded ephemeral investigation graph instance backed by an `ArgOpenProposal`. */
export function synthesizeSituationGraph(
  event: SituationTriggerEvent,
  opts: {
    readonly capabilities: readonly InvestigationCapability[];
    readonly ttlMinutes: number;
    readonly budgetUsd: number;
    readonly nowIso?: string;
    readonly instanceId?: string;
  },
): SituationGraphInstance {
  if (!event.source?.url?.trim() || !event.source?.fetchedAt?.trim()) {
    throw new Error('trigger event missing required source {url, fetchedAt}');
  }
  if (opts.ttlMinutes <= 0 || opts.budgetUsd <= 0) {
    throw new Error('ttlMinutes and budgetUsd must be positive');
  }
  if (opts.capabilities.length === 0) {
    throw new Error('at least one investigation capability is required');
  }

  const createdMs = Date.parse(opts.nowIso ?? event.occurredAt);
  if (!Number.isFinite(createdMs)) throw new Error('invalid timestamp');
  const createdAt = new Date(createdMs).toISOString();
  const expiresAt = new Date(createdMs + opts.ttlMinutes * 60_000).toISOString(); // Source: 내부 문서 `MARKET-EVENT-GRAPH` §3c (TTL in minutes)
  const instanceId = opts.instanceId ?? `sit-${randomUUID().slice(0, 12)}`;
  const perNodeBudget = Number((opts.budgetUsd / opts.capabilities.length).toFixed(4));

  const nodes: SituationGraphNode[] = opts.capabilities.map((cap, idx) => {
    const allow = CAPABILITY_EGRESS[cap];
    if (allow.some((entry) => entry.includes('*'))) {
      throw new Error(`wildcard egress forbidden for ${cap}`);
    }
    return {
      nodeId: `investigate-${idx + 1}-${cap}`,
      capability: cap,
      egressAllowlist: allow,
      readOnly: true,
      maxCostUsd: perNodeBudget,
    };
  });

  const proposal: ArgOpenProposal = {
    apiVersion: 'elanous.dev/arg-proposal/v1',
    verb: 'synthesize-situation-investigation',
    rationale: `Unseen situation ${event.clusterId} (novelty=${event.novelty}, shock=${event.shockImpact})`,
    changes: nodes.map((node) => ({
      kind: 'node' as const,
      node: {
        nodeId: node.nodeId,
        capability: node.capability,
        egressAllowlist: [...node.egressAllowlist],
        readOnly: node.readOnly,
      },
    })),
    rollbackWhen: [`expired_at:${expiresAt}`, `budget_exceeded:${opts.budgetUsd}`],
  };

  return {
    instanceId,
    triggerEventId: event.eventId,
    createdAt,
    expiresAt,
    budgetUsd: opts.budgetUsd,
    status: 'open',
    proposal,
    nodes,
  };
}

/** Validates an egress host against a node's explicit allowlist (`net:<host>` or `browser:human-session`). */
export function isEgressAllowed(node: SituationGraphNode, targetHost: string | undefined): boolean {
  if (!targetHost) return true;
  if (targetHost.includes('*')) return false;
  if (node.egressAllowlist.includes('browser:human-session') && targetHost === 'browser:human-session') return true;
  return node.egressAllowlist.includes(`net:${targetHost}`);
}

/**
 * Runs a complete historical/live situation investigation replay:
 *   synthesize graph -> collect sourced evidence (within budget, TTL, and egress) ->
 *   propose ontology hypothesis edges -> verify against realized market series ->
 *   produce a bounded response playbook draft.
 */
export function runSituationInvestigationReplay(input: {
  readonly event: SituationTriggerEvent;
  readonly thresholds: SynthesisThresholds;
  readonly capabilities: readonly InvestigationCapability[];
  readonly ttlMinutes: number;
  readonly budgetUsd: number;
  readonly evaluationIso: string;
  readonly observations: readonly RawCapabilityObservation[];
  readonly proposeHypotheses: (evidence: readonly SourcedEvidenceItem[]) => readonly OntologyHypothesisEdge[];
  readonly realizedPctByTarget: Readonly<Record<string, number>>;
  readonly paperSimMaxNotionalUsd: number;
  readonly draftSpec: {
    readonly title: string;
    readonly capLevel: 'cap:L1' | 'cap:L2' | 'cap:L3';
    readonly estimatedNotionalUsd: number;
    readonly requestsLiveOrder: boolean;
    readonly steps: readonly string[];
  };
}): SituationReplayOutcome {
  const gate = shouldSynthesizeSituationGraph(input.event, input.thresholds);
  if (!gate.trigger) {
    return {
      triggered: false,
      instance: null,
      evidenceLedger: [],
      rejectedEvidence: [],
      spentUsd: 0,
      budgetExhausted: false,
      hypotheses: [],
      verifications: [],
      playbookDraft: null,
    };
  }

  const instance = synthesizeSituationGraph(input.event, {
    capabilities: input.capabilities,
    ttlMinutes: input.ttlMinutes,
    budgetUsd: input.budgetUsd,
    nowIso: input.event.occurredAt,
  });

  const evalMs = Date.parse(input.evaluationIso);
  const expMs = Date.parse(instance.expiresAt);
  if (evalMs >= expMs) {
    return {
      triggered: true,
      instance: { ...instance, status: 'expired' },
      evidenceLedger: [],
      rejectedEvidence: [{ capability: input.capabilities[0]!, reason: 'instance-expired' }],
      spentUsd: 0,
      budgetExhausted: false,
      hypotheses: [],
      verifications: [],
      playbookDraft: null,
    };
  }

  const nodeByCap = new Map(instance.nodes.map((n) => [n.capability, n]));
  const evidenceLedger: SourcedEvidenceItem[] = [];
  const rejectedEvidence: Array<{ capability: InvestigationCapability; reason: string }> = [];
  let spentUsd = 0;
  let budgetExhausted = false;

  for (const obs of input.observations) {
    const node = nodeByCap.get(obs.capability);
    if (!node) {
      rejectedEvidence.push({ capability: obs.capability, reason: 'capability-not-in-graph' });
      continue;
    }
    if (!obs.sourceUrl?.trim() || !obs.fetchedAt?.trim()) {
      rejectedEvidence.push({ capability: obs.capability, reason: 'missing-source-citation' });
      continue;
    }
    if (!isEgressAllowed(node, obs.targetHost)) {
      rejectedEvidence.push({ capability: obs.capability, reason: `egress-denied:${obs.targetHost ?? ''}` });
      continue;
    }
    if (obs.costUsd < 0 || spentUsd + obs.costUsd > instance.budgetUsd) {
      budgetExhausted = true;
      rejectedEvidence.push({ capability: obs.capability, reason: 'budget-exceeded' });
      continue;
    }
    const sanitized = sanitizeExternalEvidenceData(obs.rawText);
    spentUsd = Number((spentUsd + obs.costUsd).toFixed(4));
    evidenceLedger.push({
      evidenceId: `ev-${evidenceLedger.length + 1}-${obs.capability}`,
      capability: obs.capability,
      sourceUrl: obs.sourceUrl.trim(),
      fetchedAt: obs.fetchedAt.trim(),
      data: {
        summary: sanitized.safeSummary,
        ...(obs.metrics ?? {}),
      },
      promptInjectionFlagged: sanitized.promptInjectionFlagged,
      costUsd: obs.costUsd,
    });
  }

  const validIds = new Set(evidenceLedger.map((e) => e.evidenceId));
  const rawHypotheses = input.proposeHypotheses(evidenceLedger);
  const hypotheses: OntologyHypothesisEdge[] = rawHypotheses.filter(
    (edge) => edge.sourceRefs.length > 0 && edge.sourceRefs.every((ref) => validIds.has(ref)),
  );

  const verifications: HypothesisVerificationResult[] = hypotheses.map((edge) => {
    const realized = input.realizedPctByTarget[edge.to];
    if (typeof realized !== 'number' || !Number.isFinite(realized)) {
      return {
        edgeId: edge.edgeId,
        realizedMagnitudePct: 0,
        verdict: 'inconclusive',
        rationale: `no realized market observation for ${edge.to}`,
      };
    }
    const expectedSign = edge.direction === 'positive' ? 1 : -1;
    const sameSign = realized !== 0 && Math.sign(realized) === expectedSign;
    const reachedHalf = Math.abs(realized) >= Math.abs(edge.expectedMagnitudePct) * 0.5;
    if (sameSign && reachedHalf) {
      return {
        edgeId: edge.edgeId,
        realizedMagnitudePct: realized,
        verdict: 'confirming',
        rationale: `${edge.to} moved ${realized}% matching ${edge.direction} hypothesis (${edge.expectedMagnitudePct}%)`,
      };
    }
    return {
      edgeId: edge.edgeId,
      realizedMagnitudePct: realized,
      verdict: 'diverging',
      rationale: `${edge.to} moved ${realized}% diverging from ${edge.direction} hypothesis (${edge.expectedMagnitudePct}%)`,
    };
  });

  const updatedHypotheses: OntologyHypothesisEdge[] = hypotheses.map((edge) => {
    const v = verifications.find((item) => item.edgeId === edge.edgeId);
    if (v?.verdict === 'confirming') return { ...edge, status: 'confirmed' };
    if (v?.verdict === 'diverging') return { ...edge, status: 'refuted' };
    return edge;
  });

  const withinPaperCap =
    !input.draftSpec.requestsLiveOrder
    && input.draftSpec.capLevel !== 'cap:L3'
    && input.draftSpec.estimatedNotionalUsd <= input.paperSimMaxNotionalUsd;

  const approvalReason = withinPaperCap
    ? null
    : input.draftSpec.requestsLiveOrder
      ? 'live-order-requires-human-approval'
      : input.draftSpec.capLevel === 'cap:L3'
        ? 'cap-L3-promotion-requires-human-approval'
        : 'notional-exceeds-paper-sim-cap';

  const playbookDraft: PlaybookDraft = {
    draftId: `pb-${instance.instanceId}`,
    instanceId: instance.instanceId,
    title: input.draftSpec.title,
    capLevel: input.draftSpec.capLevel,
    estimatedNotionalUsd: input.draftSpec.estimatedNotionalUsd,
    paperOnly: !input.draftSpec.requestsLiveOrder,
    executionMode: withinPaperCap ? 'paper-sim-allowed' : 'human-approval-required',
    approvalReason,
    steps: input.draftSpec.steps,
    sourceEvidenceIds: evidenceLedger.map((e) => e.evidenceId),
  };

  return {
    triggered: true,
    instance: { ...instance, status: 'verified' },
    evidenceLedger,
    rejectedEvidence,
    spentUsd,
    budgetExhausted,
    hypotheses: updatedHypotheses,
    verifications,
    playbookDraft,
  };
}
