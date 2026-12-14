import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { HARNESS_CORE_KINDS } from '../graph-kinds/registry.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
} from '../graph-runner/capabilities.js';
import { runGraph, type GraphRunState } from '../graph-runner/runner.js';
import { renderGraphDataParts, resolveGraphDataItems } from '../graph-v2/data-observe.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { parseWorkflowFilterWhere, type GraphV2MapWhere } from '../graph-v2/map-where.js';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { runWorkflowViaGraphToCompletion as runWorkflowToCompletion } from './wf-graph-native.js';
import { topoSort } from '../workflow-runtime/schema.js';
import type {
  DagNode,
  FilterNode,
  KnowledgeNode,
  SetNode,
  TemplateNode,
  WorkflowDefinition,
  WorkflowDeps,
} from '../workflow-runtime/types.js';

export type KnowledgeSearchFn = NonNullable<WorkflowDeps['searchObsidian']>;

const VARIABLE_RE = /\\\$|\$ARGUMENTS\b|\$ARTIFACTS_DIR\b|\$([a-z0-9]+(?:-[a-z0-9]+)*)\.output(?:\.([A-Za-z_][A-Za-z0-9_.]*))?/g;
const TEMPLATE_TAG_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const TEMPLATE_NODE_REF_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.output(?:\.([A-Za-z_][A-Za-z0-9_.]*))?$/;
const SINGLE_WORKFLOW_REF_RE = /^\$(?:ARGUMENTS|ARTIFACTS_DIR|([a-z0-9]+(?:-[a-z0-9]+)*)\.output(?:\.([A-Za-z_][A-Za-z0-9_.]*))?)$/;
const CORE_KIND_SET = new Set<string>(HARNESS_CORE_KINDS);

export type WorkflowDataNodeKind = 'set' | 'template' | 'filter' | 'knowledge';

export interface LoweredWorkflowDataNodeSummary {
  readonly id: string;
  readonly sourceKind: WorkflowDataNodeKind;
  readonly targetKind: 'observe' | 'capability';
  readonly requires?: string;
  readonly mapWhere?: GraphV2MapWhere;
  readonly inputRefs: readonly string[];
}

export interface LowerWorkflowDataResultOk {
  readonly ok: true;
  readonly yaml: string;
  readonly template: GraphTemplateSpec;
  readonly loweredNodes: readonly LoweredWorkflowDataNodeSummary[];
  readonly inputRefs: readonly string[];
  readonly newKindsAdded: 0;
  readonly expressionEnginesAdded: 0;
}

export type LowerWorkflowDataResult =
  | LowerWorkflowDataResultOk
  | { readonly ok: false; readonly reason: string };

function literalChunk(text: string): string | { readonly escapedDollar: string } {
  return text.startsWith('$') ? { escapedDollar: `\\${text}` } : text;
}

function collapseBindingParts(parts: ReadonlyArray<string | { readonly escapedDollar: string }>): unknown {
  const compact = parts.filter(part => part !== '');
  if (compact.length === 0) return '';
  if (compact.length === 1) return compact[0]!;
  return compact;
}

function lowerWorkflowInterpolatedValue(
  expr: string,
  knownNodeIds: ReadonlySet<string>,
  knowledgeNodeIds: ReadonlySet<string>,
  refs: string[],
): unknown {
  const parts: Array<string | { readonly escapedDollar: string }> = [];
  let cursor = 0;
  for (const match of expr.matchAll(VARIABLE_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push(literalChunk(expr.slice(cursor, start)));
    const token = match[0]!;
    if (token.startsWith('\\$')) {
      parts.push({ escapedDollar: token });
    } else if (token === '$ARGUMENTS') {
      parts.push('$input.arguments');
      refs.push('$input.arguments');
    } else if (token === '$ARTIFACTS_DIR') {
      parts.push('$input.artifactsDir');
      refs.push('$input.artifactsDir');
    } else if (typeof match[1] === 'string') {
      const nodeId = match[1];
      const fieldPath = match[2];
      if (knownNodeIds.has(nodeId)) {
        const ref = fieldPath
          ? `$${nodeId}.result.${fieldPath}`
          : knowledgeNodeIds.has(nodeId) ? `$${nodeId}.result.output` : `$${nodeId}.result`;
        parts.push(ref);
        refs.push(ref);
      }
    }
    cursor = start + token.length;
  }
  if (cursor < expr.length) parts.push(literalChunk(expr.slice(cursor)));
  return collapseBindingParts(parts);
}

function lowerWorkflowTemplateParts(
  template: string,
  knownNodeIds: ReadonlySet<string>,
  knowledgeNodeIds: ReadonlySet<string>,
  refs: string[],
): unknown {
  const parts: Array<string | { readonly escapedDollar: string }> = [];
  let cursor = 0;
  for (const match of template.matchAll(TEMPLATE_TAG_RE)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push(literalChunk(template.slice(cursor, start)));
    const raw = match[1]!.trim();
    if (raw === 'ARGUMENTS') {
      parts.push('$input.arguments');
      refs.push('$input.arguments');
    } else if (raw === 'ARTIFACTS_DIR') {
      parts.push('$input.artifactsDir');
      refs.push('$input.artifactsDir');
    } else {
      const nodeRef = TEMPLATE_NODE_REF_RE.exec(raw);
      if (nodeRef && knownNodeIds.has(nodeRef[1]!)) {
        const ref = nodeRef[2]
          ? `$${nodeRef[1]}.result.${nodeRef[2]}`
          : knowledgeNodeIds.has(nodeRef[1]!) ? `$${nodeRef[1]}.result.output` : `$${nodeRef[1]}.result`;
        parts.push(ref);
        refs.push(ref);
      }
    }
    cursor = start + match[0]!.length;
  }
  if (cursor < template.length) parts.push(literalChunk(template.slice(cursor)));
  return collapseBindingParts(parts);
}

function isSetNode(node: DagNode): node is SetNode {
  return 'set' in node && node.set !== undefined;
}
function isTemplateNode(node: DagNode): node is TemplateNode {
  return 'template' in node && node.template !== undefined;
}
function isFilterNode(node: DagNode): node is FilterNode {
  return 'filter' in node && node.filter !== undefined;
}
function isKnowledgeNode(node: DagNode): node is KnowledgeNode {
  return 'knowledge' in node && node.knowledge !== undefined;
}

function lowerFilterItemsSource(
  itemsExpr: string,
  knownNodeIds: ReadonlySet<string>,
  knowledgeNodeIds: ReadonlySet<string>,
  refs: string[],
): { readonly ok: true; readonly over: string | unknown[] } | { readonly ok: false; readonly reason: string } {
  const trimmed = itemsExpr.trim();
  const refMatch = SINGLE_WORKFLOW_REF_RE.exec(trimmed);
  if (refMatch) {
    if (trimmed === '$ARGUMENTS') {
      refs.push('$input.arguments');
      return { ok: true, over: '$input.arguments' };
    }
    if (trimmed === '$ARTIFACTS_DIR') {
      refs.push('$input.artifactsDir');
      return { ok: true, over: '$input.artifactsDir' };
    }
    const nodeId = refMatch[1]!;
    const fieldPath = refMatch[2];
    if (!knownNodeIds.has(nodeId)) {
      return { ok: true, over: [] };
    }
    const ref = fieldPath
      ? `$${nodeId}.result.${fieldPath}`
      : knowledgeNodeIds.has(nodeId) ? `$${nodeId}.result.output` : `$${nodeId}.result`;
    refs.push(ref);
    return { ok: true, over: ref };
  }
  if (trimmed.includes('$')) {
    return { ok: false, reason: `filter items must be a single $ref or literal array/lines: ${trimmed}` };
  }
  return { ok: true, over: resolveGraphDataItems(trimmed) };
}

/** Lower a workflow composed of `set`, `template`, `filter` (`map.where` two-term), and `knowledge` (`store.read@1`) into Graph v2 YAML + IR. */
export function lowerWorkflowDataToGraphV2(workflow: WorkflowDefinition): LowerWorkflowDataResult {
  if ((workflow.concurrency ?? 1) !== 1) return { ok: false, reason: 'concurrency > 1' };
  if (!workflow.nodes.length) return { ok: false, reason: 'empty workflow' };
  if (workflow.nodes.some(node => node.on_error)) return { ok: false, reason: 'error routing' };
  if (workflow.nodes.some(node => node.when)) return { ok: false, reason: 'node when condition' };
  let order: string[];
  try { order = topoSort(workflow.nodes); }
  catch (error) { return { ok: false, reason: String(error) }; }
  if (order.length !== workflow.nodes.length || new Set(order).size !== order.length) {
    return { ok: false, reason: 'invalid topology' };
  }
  const byId = new Map(workflow.nodes.map(node => [node.id, node] as const));
  const knownNodeIds = new Set<string>();
  const knowledgeNodeIds = new Set<string>();
  const v2Nodes: Record<string, unknown>[] = [];
  const loweredNodes: LoweredWorkflowDataNodeSummary[] = [];
  const allRefs: string[] = [];

  for (const id of order) {
    const node = byId.get(id)!;
    const nodeRefs: string[] = [];
    if (isSetNode(node)) {
      const fields: Record<string, unknown> = {};
      for (const [key, expr] of Object.entries(node.set.fields)) {
        fields[key] = lowerWorkflowInterpolatedValue(expr, knownNodeIds, knowledgeNodeIds, nodeRefs);
      }
      v2Nodes.push({ id, type: 'observe', with: { fields } });
      loweredNodes.push({ id, sourceKind: 'set', targetKind: 'observe', inputRefs: [...new Set(nodeRefs)] });
    } else if (isTemplateNode(node)) {
      const template = lowerWorkflowTemplateParts(node.template.template, knownNodeIds, knowledgeNodeIds, nodeRefs);
      v2Nodes.push({ id, type: 'observe', with: { template } });
      loweredNodes.push({ id, sourceKind: 'template', targetKind: 'observe', inputRefs: [...new Set(nodeRefs)] });
    } else if (isFilterNode(node)) {
      const parsedWhere = parseWorkflowFilterWhere(node.filter.condition, knownNodeIds, 'item');
      if (!parsedWhere.ok) return { ok: false, reason: `filter ${id}: ${parsedWhere.reason}` };
      const loweredOver = lowerFilterItemsSource(node.filter.items, knownNodeIds, knowledgeNodeIds, nodeRefs);
      if (!loweredOver.ok) return { ok: false, reason: `filter ${id}: ${loweredOver.reason}` };
      if (typeof parsedWhere.where.right === 'string' && parsedWhere.where.right.startsWith('$')) {
        nodeRefs.push(parsedWhere.where.right);
      }
      v2Nodes.push({
        id,
        type: 'observe',
        map: { over: loweredOver.over, as: 'item', where: parsedWhere.where },
      });
      loweredNodes.push({
        id,
        sourceKind: 'filter',
        targetKind: 'observe',
        mapWhere: parsedWhere.where,
        inputRefs: [...new Set(nodeRefs)],
      });
    } else if (isKnowledgeNode(node)) {
      const query = lowerWorkflowInterpolatedValue(node.knowledge.query, knownNodeIds, knowledgeNodeIds, nodeRefs);
      const limit = node.knowledge.limit ?? 5;
      v2Nodes.push({
        id,
        type: 'store',
        requires: 'store.read@1',
        with: { op: 'query', collection: 'knowledge', query, limit },
      });
      loweredNodes.push({
        id,
        sourceKind: 'knowledge',
        targetKind: 'capability',
        requires: 'store.read@1',
        inputRefs: [...new Set(nodeRefs)],
      });
      knowledgeNodeIds.add(id);
    } else {
      return { ok: false, reason: `unsupported workflow data node kind: ${id}` };
    }
    allRefs.push(...nodeRefs);
    knownNodeIds.add(id);
  }

  const edges: Record<string, unknown>[] = [];
  for (let i = 0; i < order.length; i++) {
    const from = order[i]!;
    const next = i + 1 < order.length ? order[i + 1]! : 'done';
    const summary = loweredNodes[i]!;
    if (summary.sourceKind === 'knowledge') {
      edges.push({ from, on: 'outcome', map: { done: next, failed: 'failed' } });
    } else {
      edges.push({ from, to: next });
    }
  }

  const doc = {
    apiVersion: 'elanous.dev/graph/v2',
    graph: {
      id: workflow.name,
      version: '1.0.0',
      layer: 'flow',
      purpose: workflow.description || `WF2G lowered workflow ${workflow.name}`,
    },
    entry: order[0]!,
    nodes: v2Nodes,
    edges,
    terminal: ['done', 'failed'],
  };
  const yaml = stringifyYaml(doc);
  const lowered = lowerGraphV2(yaml, { label: `wf2g:${workflow.name}` });
  if (!lowered.template || lowered.errors.length > 0) {
    return {
      ok: false,
      reason: lowered.errors.map(issue => `${issue.path}: ${issue.message}`).join('; ') || 'graph v2 lowering failed',
    };
  }
  const unknownKinds = lowered.template.nodes.filter(node => !CORE_KIND_SET.has(node.kind)).map(node => node.kind);
  if (unknownKinds.length > 0) {
    return { ok: false, reason: `unexpected non-core graph kinds: ${unknownKinds.join(', ')}` };
  }
  return {
    ok: true,
    yaml,
    template: lowered.template,
    loweredNodes,
    inputRefs: [...new Set(allRefs)],
    newKindsAdded: 0,
    expressionEnginesAdded: 0,
  };
}

export interface KnowledgeCitation {
  readonly source: string;
  readonly span: { readonly line: number; readonly text: string };
  /** Share of query terms found in the cited line, 0..1. */
  readonly score: number;
}

/** One citation per returned match — never invented when there are no matches. */
export function knowledgeCitations(query: string,
  matches: readonly { readonly path: string; readonly lineNumber: number; readonly snippet: string }[]): KnowledgeCitation[] {
  const terms = [...new Set(query.toLowerCase().split(/\s+/u).filter(Boolean))];
  return matches.map(match => {
    const text = match.snippet.slice(0, 400);
    const lower = text.toLowerCase();
    const hit = terms.filter(term => lower.includes(term)).length;
    return { source: match.path, span: { line: match.lineNumber, text },
      score: terms.length === 0 ? 0 : Math.round((hit / terms.length) * 1000) / 1000 };
  });
}

/** Register the `store.read@1` (`cap:store`) search contract backed by an injected knowledge search seam. */
export function createKnowledgeStoreReadRegistry(
  searchObsidian: KnowledgeSearchFn,
  baseRegistry: GraphCapabilityRegistry = emptyGraphCapabilityRegistry(),
): GraphCapabilityRegistry {
  let registry = registerGraphCapabilityContract(baseRegistry, {
    id: 'store.read@1',
    input: {
      type: 'object',
      required: ['op', 'query'],
      properties: {
        op: { type: 'string' },
        collection: { type: 'string' },
        query: {},
        limit: { type: 'number' },
      },
    },
    output: {
      type: 'object',
      required: ['output', 'items', 'citations'],
      properties: {
        output: { type: 'string' },
        items: { type: 'array' },
        citations: {
          type: 'array',
          items: { type: 'object', required: ['source', 'span', 'score'], properties: { source: { type: 'string' }, score: { type: 'number' } } },
        },
      },
    },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'cap-store-knowledge-search',
    provides: ['store.read@1'],
    tier: 'free',
    preserveFailureCodes: ['STORE_READ_FAILED'],
    invoke: async context => {
      const request = (context.nodeInput ?? context.input ?? {}) as Record<string, unknown>;
      const query = renderGraphDataParts(request.query);
      const limit = typeof request.limit === 'number' && Number.isFinite(request.limit) ? request.limit : 5;
      try {
        const found = await searchObsidian({ query, limit });
        if (found.error) {
          return {
            ok: false,
            outcome: 'failed',
            error: `STORE_READ_FAILED: ${found.error}`,
            evidence: { contract: 'store.read@1', query, limit, cause: found.error },
          };
        }
        const matches = found.matches;
        const citations = knowledgeCitations(query, matches.slice(0, limit));
        const formatted = matches.slice(0, limit)
          .map(match => `— ${match.path}:${match.lineNumber}\n${match.snippet.slice(0, 400)}`)
          .join('\n\n');
        return {
          ok: true,
          outcome: 'done',
          result: { output: formatted, items: matches, citations, ...(matches.length === 0 ? { reason: 'no matches' } : {}) },
          evidence: {
            contract: 'store.read@1',
            query,
            limit,
            matchCount: matches.length,
            ...(matches.length === 0 ? { error: 'no matches' } : {}),
          },
        };
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        return {
          ok: false,
          outcome: 'failed',
          error: `STORE_READ_FAILED: ${message}`,
          evidence: { contract: 'store.read@1', query, limit, cause: message },
        };
      }
    },
  });
  return registry;
}

export interface Wf2gNodeOutputComparison {
  readonly nodeId: string;
  readonly sourceKind: WorkflowDataNodeKind;
  readonly targetKind: 'observe' | 'capability';
  readonly workflowOutput: unknown;
  readonly graphResult: unknown;
  readonly equal: boolean;
}

export interface Wf2gFailureObservation {
  readonly graphStatus: GraphRunState['status'];
  readonly nodeId: string;
  readonly contract?: string;
  readonly error?: string;
  readonly cause?: string;
}

export interface Wf2gDataBindReceipt {
  readonly verdict: 'PASS' | 'FAIL';
  readonly workflowName: string;
  readonly newKindsAdded: 0;
  readonly expressionEnginesAdded: 0;
  readonly loweredNodes: readonly LoweredWorkflowDataNodeSummary[];
  readonly inputReferences: {
    readonly all: readonly string[];
    readonly hasInputRef: boolean;
    readonly hasNodeResultRef: boolean;
  };
  readonly filterMapWhere: readonly { readonly nodeId: string; readonly where: GraphV2MapWhere }[];
  readonly knowledgeContract: readonly { readonly nodeId: string; readonly requires: string }[];
  readonly outputsMatch: boolean;
  readonly perNodeComparison: readonly Wf2gNodeOutputComparison[];
  readonly graphStatus: GraphRunState['status'];
  readonly failureObserved?: Wf2gFailureObservation;
}

function parseNodeRecordJson(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

/** Run original workflow vs WF2G-lowered Graph v2 in isolated test universes and emit a verification receipt. */
export async function runWf2gDataBindEquivalence(options: {
  readonly workflow: WorkflowDefinition;
  readonly arguments: string;
  readonly artifactsDir?: string;
  readonly searchObsidian: KnowledgeSearchFn;
}): Promise<Wf2gDataBindReceipt> {
  const lowered = lowerWorkflowDataToGraphV2(options.workflow);
  if (!lowered.ok) {
    throw new Error(`WF2G lowering failed: ${lowered.reason}`);
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'wf2g-data-bind-'));
  const artifactsDir = options.artifactsDir ?? join(tempRoot, 'artifacts');
  try {
    const wfConfigDir = join(tempRoot, 'wf-config');
    const deps: WorkflowDeps = {
      callLLM: async () => '',
      runBash: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
      searchObsidian: options.searchObsidian,
    };
    setElanousConfigDir(wfConfigDir);
    const wfResult = await runWorkflowToCompletion({
      workflow: options.workflow,
      arguments: options.arguments,
      artifactsDir,
    }, deps);
    resetElanousConfigDir();

    const graphPath = join(tempRoot, 'graph.yaml');
    writeFileSync(join(tempRoot, 'recipes.yaml'), '{}\n');
    writeFileSync(graphPath, lowered.yaml);
    const stateRoot = join(tempRoot, 'graph-state');
    const registry = createKnowledgeStoreReadRegistry(options.searchObsidian);
    const graphState = await runGraph(graphPath, {
      input: { arguments: options.arguments, artifactsDir },
      quiet: true,
      deps: { root: stateRoot, capabilityProviders: registry },
    });

    const graphOutputs = new Map<string, Record<string, unknown>>();
    for (const record of graphState.nodes) {
      const parsed = parseNodeRecordJson(record.output);
      if (parsed) graphOutputs.set(record.nodeId, parsed);
    }

    const perNodeComparison: Wf2gNodeOutputComparison[] = lowered.loweredNodes.map(node => {
      const wfOutput = wfResult.outputs[node.id]?.output;
      const graphEnvelope = graphOutputs.get(node.id);
      const rawGraphResult = graphEnvelope?.result;
      const graphResult = node.sourceKind === 'knowledge'
        && rawGraphResult && typeof rawGraphResult === 'object' && !Array.isArray(rawGraphResult)
        ? (rawGraphResult as Record<string, unknown>).output
        : rawGraphResult;
      const equal = JSON.stringify(wfOutput) === JSON.stringify(graphResult);
      return {
        nodeId: node.id,
        sourceKind: node.sourceKind,
        targetKind: node.targetKind,
        workflowOutput: wfOutput,
        graphResult,
        equal,
      };
    });

    const failedRecord = graphState.nodes.find(record => !record.ok);
    const failedEnvelope = failedRecord ? parseNodeRecordJson(failedRecord.output) : undefined;
    const failedEvidence = failedEnvelope?.evidence && typeof failedEnvelope.evidence === 'object'
      ? failedEnvelope.evidence as Record<string, unknown> : undefined;
    const failureCause = typeof failedEvidence?.cause === 'string'
      ? failedEvidence.cause
      : typeof failedRecord?.error === 'string' && failedRecord.error.includes(': ')
        ? failedRecord.error.slice(failedRecord.error.indexOf(': ') + 2)
        : undefined;
    const failureObserved: Wf2gFailureObservation | undefined = graphState.status === 'failed' || failedRecord
      ? {
          graphStatus: graphState.status,
          nodeId: failedRecord?.nodeId ?? 'unknown',
          contract: typeof failedEvidence?.contract === 'string'
            ? failedEvidence.contract
            : typeof failedEvidence?.contractId === 'string' ? failedEvidence.contractId : undefined,
          ...(failedRecord?.error ? { error: failedRecord.error } : {}),
          ...(failureCause ? { cause: failureCause } : {}),
        }
      : undefined;

    const outputsMatch = graphState.status === 'done' && perNodeComparison.every(entry => entry.equal);
    const hasInputRef = lowered.inputRefs.some(ref => ref === '$input' || ref.startsWith('$input.'));
    const hasNodeResultRef = lowered.inputRefs.some(ref => ref.includes('.result'));
    const filterMapWhere = lowered.loweredNodes
      .filter((node): node is LoweredWorkflowDataNodeSummary & { readonly mapWhere: GraphV2MapWhere } => node.mapWhere !== undefined)
      .map(node => ({ nodeId: node.id, where: node.mapWhere }));
    const knowledgeContract = lowered.loweredNodes
      .filter((node): node is LoweredWorkflowDataNodeSummary & { readonly requires: string } => node.requires !== undefined)
      .map(node => ({ nodeId: node.id, requires: node.requires }));

    return {
      verdict: outputsMatch && lowered.newKindsAdded === 0 && lowered.expressionEnginesAdded === 0 ? 'PASS' : 'FAIL',
      workflowName: options.workflow.name,
      newKindsAdded: lowered.newKindsAdded,
      expressionEnginesAdded: lowered.expressionEnginesAdded,
      loweredNodes: lowered.loweredNodes,
      inputReferences: {
        all: lowered.inputRefs,
        hasInputRef,
        hasNodeResultRef,
      },
      filterMapWhere,
      knowledgeContract,
      outputsMatch,
      perNodeComparison,
      graphStatus: graphState.status,
      ...(failureObserved ? { failureObserved } : {}),
    };
  } finally {
    resetElanousConfigDir();
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
