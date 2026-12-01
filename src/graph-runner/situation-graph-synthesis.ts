import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { parseArgOpenProposal, type ArgOpenProposal } from './arg-open-proposal.js';

export interface SituationCapabilityNodeSpec {
  readonly id: string;
  readonly contract: string;
  readonly readOnly: boolean;
}

export interface SituationSynthesisPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly thresholds: {
    readonly noveltyMin: number;
    readonly relationShockMin: number;
  };
  readonly lifecycle: {
    readonly ttlMs: number;
    readonly maxActiveInstances: number;
    readonly maxNodes: number;
    readonly maxLlmCalls: number;
    readonly maxToolCalls: number;
  };
  readonly allowedCapabilityNodes: readonly SituationCapabilityNodeSpec[];
  readonly forbiddenCapabilities: readonly string[];
  readonly outputPolicy: {
    readonly ontologyInitialStatus: 'hypothesis';
    readonly draftPlaybookStatus: 'pending_approval';
    readonly liveExecutionAllowed: false;
  };
  readonly graphTemplate: {
    readonly synthesisNodeId: string;
    readonly synthesisRecipe: string;
    readonly terminalNodeId: string;
  };
}

export interface SituationClusterSignal {
  readonly clusterId: string;
  readonly summary: string;
  readonly noveltyScore: number;
  readonly relationShockScore: number;
  readonly requestedCapabilities: readonly string[];
  readonly seedEntities: readonly string[];
}

export interface SituationTriggerAssessment {
  readonly triggered: boolean;
  readonly triggerKind: 'novelty' | 'relation_shock' | 'both' | 'none';
  readonly noveltyExceeded: boolean;
  readonly relationShockExceeded: boolean;
}

export interface SituationHypothesisOutput {
  readonly hypothesisEntities: readonly string[];
  readonly hypothesisEdges: ReadonlyArray<{ readonly from: string; readonly to: string; readonly relation: string }>;
  readonly draftPlaybookId: string;
  readonly ontologyStatus: 'hypothesis';
  readonly playbookStatus: 'pending_approval';
  readonly liveExecutionAllowed: false;
}

export interface SituationGraphInstance {
  readonly instanceId: string;
  readonly clusterId: string;
  readonly triggerKind: 'novelty' | 'relation_shock' | 'both';
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly proposal: ArgOpenProposal;
  readonly graph: GraphTemplateSpec;
  readonly capabilities: readonly SituationCapabilityNodeSpec[];
  readonly maxLlmCalls: number;
  readonly maxToolCalls: number;
  usedLlmCalls: number;
  usedToolCalls: number;
  output?: SituationHypothesisOutput;
}

export interface SituationLedgerEntry {
  readonly seq: number;
  readonly timestampMs: number;
  readonly instanceId: string;
  readonly clusterId: string;
  readonly action: 'opened' | 'budget_used' | 'output_recorded' | 'expired';
  readonly detail: Readonly<Record<string, unknown>>;
}

export class SituationBudgetExceededError extends Error {
  readonly instanceId: string;
  readonly resource: 'llm_calls' | 'tool_calls' | 'active_instances' | 'nodes';

  constructor(
    instanceId: string,
    resource: 'llm_calls' | 'tool_calls' | 'active_instances' | 'nodes',
    message: string,
  ) {
    super(message);
    this.name = 'SituationBudgetExceededError';
    this.instanceId = instanceId;
    this.resource = resource;
  }
}

export class SituationCapabilityDeniedError extends Error {
  readonly capability: string;

  constructor(capability: string, message: string) {
    super(message);
    this.name = 'SituationCapabilityDeniedError';
    this.capability = capability;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`situation synthesis policy field ${field} must be a non-empty string`);
  }
  return value.trim();
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`situation synthesis policy field ${field} must be a finite number`);
  }
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`situation synthesis policy field ${field} must be a string array`);
  }
  return value.map((item) => (item as string).trim());
}

/** Load and validate the declarative situation-graph-synthesis policy YAML. */
export function loadSituationSynthesisPolicy(yamlPath: string): SituationSynthesisPolicy {
  const parsed = parseYaml(readFileSync(yamlPath, 'utf8'));
  if (!isRecord(parsed)) throw new Error('situation synthesis policy YAML must be a mapping');

  const thresholdsRaw = parsed.thresholds;
  const lifecycleRaw = parsed.lifecycle;
  const outputRaw = parsed.output_policy;
  const templateRaw = parsed.graph_template;
  if (!isRecord(thresholdsRaw) || !isRecord(lifecycleRaw) || !isRecord(outputRaw) || !isRecord(templateRaw)) {
    throw new Error('situation synthesis policy requires thresholds, lifecycle, output_policy, and graph_template mappings');
  }
  if (outputRaw.ontology_initial_status !== 'hypothesis') {
    throw new Error('output_policy.ontology_initial_status must be hypothesis');
  }
  if (outputRaw.draft_playbook_status !== 'pending_approval') {
    throw new Error('output_policy.draft_playbook_status must be pending_approval');
  }
  if (outputRaw.live_execution_allowed !== false) {
    throw new Error('output_policy.live_execution_allowed must be false');
  }

  const capsRaw = parsed.allowed_capability_nodes;
  if (!Array.isArray(capsRaw) || capsRaw.length === 0) {
    throw new Error('situation synthesis policy requires allowed_capability_nodes');
  }
  const allowedCapabilityNodes: SituationCapabilityNodeSpec[] = capsRaw.map((entry, idx) => {
    if (!isRecord(entry)) throw new Error(`allowed_capability_nodes[${idx}] must be a mapping`);
    return {
      id: asNonEmptyString(entry.id, `allowed_capability_nodes[${idx}].id`),
      contract: asNonEmptyString(entry.contract, `allowed_capability_nodes[${idx}].contract`),
      readOnly: entry.read_only === true,
    };
  });

  return {
    schema: asFiniteNumber(parsed.schema, 'schema'),
    policyId: asNonEmptyString(parsed.policy_id, 'policy_id'),
    thresholds: {
      noveltyMin: asFiniteNumber(thresholdsRaw.novelty_min, 'thresholds.novelty_min'),
      relationShockMin: asFiniteNumber(thresholdsRaw.relation_shock_min, 'thresholds.relation_shock_min'),
    },
    lifecycle: {
      ttlMs: asFiniteNumber(lifecycleRaw.ttl_ms, 'lifecycle.ttl_ms'),
      maxActiveInstances: asFiniteNumber(lifecycleRaw.max_active_instances, 'lifecycle.max_active_instances'),
      maxNodes: asFiniteNumber(lifecycleRaw.max_nodes, 'lifecycle.max_nodes'),
      maxLlmCalls: asFiniteNumber(lifecycleRaw.max_llm_calls, 'lifecycle.max_llm_calls'),
      maxToolCalls: asFiniteNumber(lifecycleRaw.max_tool_calls, 'lifecycle.max_tool_calls'),
    },
    allowedCapabilityNodes,
    forbiddenCapabilities: asStringArray(parsed.forbidden_capabilities, 'forbidden_capabilities'),
    outputPolicy: {
      ontologyInitialStatus: 'hypothesis',
      draftPlaybookStatus: 'pending_approval',
      liveExecutionAllowed: false,
    },
    graphTemplate: {
      synthesisNodeId: asNonEmptyString(templateRaw.synthesis_node_id, 'graph_template.synthesis_node_id'),
      synthesisRecipe: asNonEmptyString(templateRaw.synthesis_recipe, 'graph_template.synthesis_recipe'),
      terminalNodeId: asNonEmptyString(templateRaw.terminal_node_id, 'graph_template.terminal_node_id'),
    },
  };
}

/** Assess whether a cluster's novelty or relation shock breaches synthesis thresholds. */
export function assessSituationTrigger(
  policy: SituationSynthesisPolicy,
  signal: Pick<SituationClusterSignal, 'noveltyScore' | 'relationShockScore'>,
): SituationTriggerAssessment {
  const noveltyExceeded = signal.noveltyScore >= policy.thresholds.noveltyMin;
  const relationShockExceeded = signal.relationShockScore >= policy.thresholds.relationShockMin;
  const triggerKind: SituationTriggerAssessment['triggerKind'] = noveltyExceeded && relationShockExceeded
    ? 'both'
    : noveltyExceeded
      ? 'novelty'
      : relationShockExceeded
        ? 'relation_shock'
        : 'none';
  return {
    triggered: triggerKind !== 'none',
    triggerKind,
    noveltyExceeded,
    relationShockExceeded,
  };
}

/** Manages ephemeral ad-hoc investigation graph instances with strict budget and TTL expiry into an immutable ledger. */
export class SituationGraphRegistry {
  private readonly policy: SituationSynthesisPolicy;
  private readonly active = new Map<string, SituationGraphInstance>();
  private readonly ledgerEntries: SituationLedgerEntry[] = [];
  private seq = 0;

  constructor(policy: SituationSynthesisPolicy) {
    this.policy = policy;
  }

  activeInstances(): readonly SituationGraphInstance[] {
    return [...this.active.values()];
  }

  ledger(): readonly SituationLedgerEntry[] {
    return [...this.ledgerEntries];
  }

  /** Synthesize and open an ephemeral investigation graph instance if novelty/shock thresholds are crossed. */
  synthesizeInvestigation(
    signal: SituationClusterSignal,
    nowMs: number,
  ): { readonly opened: false; readonly reason: 'below_threshold' } | { readonly opened: true; readonly instance: SituationGraphInstance } {
    this.reapExpired(nowMs);
    const assessment = assessSituationTrigger(this.policy, signal);
    if (!assessment.triggered || assessment.triggerKind === 'none') {
      return { opened: false, reason: 'below_threshold' };
    }

    if (this.active.size >= this.policy.lifecycle.maxActiveInstances) {
      throw new SituationBudgetExceededError(
        signal.clusterId,
        'active_instances',
        `active situation graph limit (${this.policy.lifecycle.maxActiveInstances}) reached`,
      );
    }

    const forbiddenSet = new Set(this.policy.forbiddenCapabilities.map((c) => c.toLowerCase()));
    const allowedById = new Map(this.policy.allowedCapabilityNodes.map((c) => [c.id, c]));
    const selectedCaps: SituationCapabilityNodeSpec[] = [];

    for (const capId of signal.requestedCapabilities) {
      if (forbiddenSet.has(capId.toLowerCase())) {
        throw new SituationCapabilityDeniedError(capId, `forbidden capability denied in situation synthesis: ${capId}`);
      }
      const spec = allowedById.get(capId);
      if (!spec) {
        throw new SituationCapabilityDeniedError(capId, `unknown capability denied in situation synthesis: ${capId}`);
      }
      if (!spec.readOnly) {
        throw new SituationCapabilityDeniedError(capId, `non-read-only capability denied in situation synthesis: ${capId}`);
      }
      if (!selectedCaps.some((s) => s.id === spec.id)) {
        selectedCaps.push(spec);
      }
    }

    // Reserve two terminal/synthesis nodes (`synthesize_hypothesis`, `done`) alongside selected capability nodes.
    const totalNodeCount = selectedCaps.length + 2;
    if (totalNodeCount > this.policy.lifecycle.maxNodes) {
      throw new SituationBudgetExceededError(
        signal.clusterId,
        'nodes',
        `synthesized node count (${totalNodeCount}) exceeds max_nodes (${this.policy.lifecycle.maxNodes})`,
      );
    }

    const sanitizedCluster = signal.clusterId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'cluster';
    const instanceId = `sit-${sanitizedCluster}-${nowMs}`;
    const expiresAtMs = nowMs + this.policy.lifecycle.ttlMs;

    const synthesisNodeId = this.policy.graphTemplate.synthesisNodeId;
    const terminalNodeId = this.policy.graphTemplate.terminalNodeId;
    const rawProposal = {
      apiVersion: 'elanous.dev/arg-proposal/v1',
      verb: 'synthesize-situation-graph',
      rationale: `${assessment.triggerKind} threshold crossed for ${signal.clusterId}: ${signal.summary}`,
      changes: [
        ...selectedCaps.map((cap) => ({
          kind: 'node' as const,
          node: { id: `probe_${cap.id}`, contract: cap.contract, readOnly: cap.readOnly },
        })),
        {
          kind: 'edge' as const,
          from: selectedCaps.length > 0 ? `probe_${selectedCaps[selectedCaps.length - 1]!.id}` : synthesisNodeId,
          to: synthesisNodeId,
          condition: 'outcome == ok',
        },
      ],
      rollbackWhen: [
        `now_ms >= ${expiresAtMs}`,
        'budget_exceeded',
      ],
    };

    const proposal = parseArgOpenProposal(rawProposal);
    if (!proposal) {
      throw new Error(`synthesized ARG open proposal failed schema validation for ${signal.clusterId}`);
    }

    const probeNodeSpecs = selectedCaps.map((cap) => ({
      nodeId: `probe_${cap.id}`,
      kind: 'agent' as const,
      recipe: cap.contract,
      maxVisits: 1,
    }));
    const graphNodes = [
      ...probeNodeSpecs,
      { nodeId: synthesisNodeId, kind: 'judge' as const, recipe: this.policy.graphTemplate.synthesisRecipe, maxVisits: 1 },
      { nodeId: terminalNodeId, kind: 'gate' as const, recipe: 'none', maxVisits: 1 },
    ];
    const graphEdges: Array<{ from: string; on: 'outcome'; map: Record<string, string> }> = [];
    for (let i = 0; i < probeNodeSpecs.length; i++) {
      const nextId = i + 1 < probeNodeSpecs.length ? probeNodeSpecs[i + 1]!.nodeId : synthesisNodeId;
      graphEdges.push({ from: probeNodeSpecs[i]!.nodeId, on: 'outcome', map: { ok: nextId, fail: terminalNodeId } });
    }
    graphEdges.push({ from: synthesisNodeId, on: 'outcome', map: { ok: terminalNodeId, fail: terminalNodeId } });

    const graph: GraphTemplateSpec = {
      graphId: `sit-inv-${sanitizedCluster}`,
      version: 1,
      entryNode: graphNodes[0]!.nodeId,
      terminalNodes: [terminalNodeId],
      nodes: graphNodes,
      edges: graphEdges,
    };

    const instance: SituationGraphInstance = {
      instanceId,
      clusterId: signal.clusterId,
      triggerKind: assessment.triggerKind,
      createdAtMs: nowMs,
      expiresAtMs,
      proposal,
      graph,
      capabilities: selectedCaps,
      maxLlmCalls: this.policy.lifecycle.maxLlmCalls,
      maxToolCalls: this.policy.lifecycle.maxToolCalls,
      usedLlmCalls: 0,
      usedToolCalls: 0,
    };

    this.active.set(instanceId, instance);
    this.appendLedger(nowMs, instanceId, signal.clusterId, 'opened', {
      triggerKind: assessment.triggerKind,
      expiresAtMs,
      capabilityIds: selectedCaps.map((c) => c.id),
      nodeCount: graph.nodes.length,
    });

    return { opened: true, instance };
  }

  /** Consume LLM/tool budget on an active instance; fails closed before any overrun can occur. */
  consumeBudget(
    instanceId: string,
    delta: { readonly llmCalls?: number; readonly toolCalls?: number },
    nowMs: number,
  ): void {
    this.reapExpired(nowMs);
    const instance = this.active.get(instanceId);
    if (!instance) {
      throw new Error(`situation graph instance not active: ${instanceId}`);
    }
    const llmDelta = delta.llmCalls ?? 0;
    const toolDelta = delta.toolCalls ?? 0;
    if (llmDelta < 0 || toolDelta < 0) {
      throw new Error('budget delta cannot be negative');
    }
    if (instance.usedLlmCalls + llmDelta > instance.maxLlmCalls) {
      throw new SituationBudgetExceededError(
        instanceId,
        'llm_calls',
        `LLM call budget exceeded (${instance.usedLlmCalls + llmDelta} > ${instance.maxLlmCalls})`,
      );
    }
    if (instance.usedToolCalls + toolDelta > instance.maxToolCalls) {
      throw new SituationBudgetExceededError(
        instanceId,
        'tool_calls',
        `tool call budget exceeded (${instance.usedToolCalls + toolDelta} > ${instance.maxToolCalls})`,
      );
    }
    instance.usedLlmCalls += llmDelta;
    instance.usedToolCalls += toolDelta;
    this.appendLedger(nowMs, instanceId, instance.clusterId, 'budget_used', {
      usedLlmCalls: instance.usedLlmCalls,
      usedToolCalls: instance.usedToolCalls,
    });
  }

  /** Attach ontology hypothesis candidates and pending-approval draft playbook to an active instance. */
  recordHypothesisOutput(
    instanceId: string,
    draft: {
      readonly hypothesisEntities: readonly string[];
      readonly hypothesisEdges: ReadonlyArray<{ readonly from: string; readonly to: string; readonly relation: string }>;
      readonly draftPlaybookId: string;
    },
    nowMs: number,
  ): SituationHypothesisOutput {
    this.reapExpired(nowMs);
    const instance = this.active.get(instanceId);
    if (!instance) {
      throw new Error(`situation graph instance not active: ${instanceId}`);
    }
    const output: SituationHypothesisOutput = {
      hypothesisEntities: [...draft.hypothesisEntities],
      hypothesisEdges: draft.hypothesisEdges.map((e) => ({ ...e })),
      draftPlaybookId: draft.draftPlaybookId,
      ontologyStatus: this.policy.outputPolicy.ontologyInitialStatus,
      playbookStatus: this.policy.outputPolicy.draftPlaybookStatus,
      liveExecutionAllowed: false,
    };
    instance.output = output;
    this.appendLedger(nowMs, instanceId, instance.clusterId, 'output_recorded', {
      draftPlaybookId: output.draftPlaybookId,
      ontologyStatus: output.ontologyStatus,
      playbookStatus: output.playbookStatus,
      entityCount: output.hypothesisEntities.length,
      edgeCount: output.hypothesisEdges.length,
    });
    return output;
  }

  /** Retire all expired instances so only immutable ledger entries remain after TTL expiry. */
  reapExpired(nowMs: number): readonly string[] {
    const expiredIds: string[] = [];
    for (const [instanceId, instance] of this.active.entries()) {
      if (nowMs >= instance.expiresAtMs) {
        this.active.delete(instanceId);
        expiredIds.push(instanceId);
        this.appendLedger(nowMs, instanceId, instance.clusterId, 'expired', {
          usedLlmCalls: instance.usedLlmCalls,
          maxLlmCalls: instance.maxLlmCalls,
          usedToolCalls: instance.usedToolCalls,
          maxToolCalls: instance.maxToolCalls,
          hadOutput: Boolean(instance.output),
        });
      }
    }
    return expiredIds;
  }

  /** Compute deterministic canonical hash of current active instances and append-only ledger. */
  canonicalHash(): string {
    const payload = {
      activeIds: [...this.active.keys()].sort(),
      ledger: this.ledgerEntries,
    };
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private appendLedger(
    timestampMs: number,
    instanceId: string,
    clusterId: string,
    action: SituationLedgerEntry['action'],
    detail: Readonly<Record<string, unknown>>,
  ): void {
    this.seq += 1;
    this.ledgerEntries.push({
      seq: this.seq,
      timestampMs,
      instanceId,
      clusterId,
      action,
      detail,
    });
  }
}
