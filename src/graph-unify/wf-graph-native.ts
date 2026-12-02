import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import type { InProcessHandler, InProcessHandlerRegistry } from '../graph-runner/in-process-registry.js';
import { runGraph, type GraphRunState } from '../graph-runner/runner.js';
import type { GraphEdgeSpec, GraphNodeSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import {
  buildWorkflowNodeContext,
  ensureDir,
  evaluateWorkflowNodeSkip,
  executeWorkflowNodeBody,
  findUnhandledFailure,
  generateRunId,
  persistNodeOutput,
  persistRunFinal,
  persistRunHeader,
  resolveRunDir,
  runWorkflowNodeStep,
  subworkflowChildRunId,
  variantOf,
  workflowFailureContinues,
} from '../workflow-runtime/node-step.js';
import { isIterationNode } from '../workflow-runtime/schema.js';
import type { DagNode, NodeOutput, RunWorkflowOpts, WorkflowDefinition, WorkflowDeps, WorkflowEvent } from '../workflow-runtime/types.js';
import { createIterationMapHandlers, lowerIterationToMap, writeIterationItemUnit, type IterationMapIds } from './wf-iteration-map.js';
import { workflowToGraph } from './wf-to-graph.js';
import { workflowGraphTriggerPlan, type WorkflowGraphSideTriggers, type WorkflowGraphTriggerPlan } from './wf-graph-trigger-plan.js';
/** The runner's top-level terminals (runner-routing topLevelTerminalStatus): a projected workflow ends at one of them. */
const TERMINALS = ['done', 'failed'] as const;

// WF2G-EXECUTE slice 1 — the workflow projection becomes a graph that runGraph itself executes.
// Every workflow node is a `handler:workflow-node` recipe; the handler reuses the executor's per-node step
// (on_error gating, trigger_rule/when skips, pins, dispatch), and node data flows only through the run ledger.
// concurrency > 1 lowers dependency levels to runGraph fan-out/join barriers bounded by max_parallel_nodes.

const NODE_HANDLER = 'workflow-node';
const BARRIER_HANDLER = 'workflow-barrier';
const SETTLE_HANDLER = 'workflow-settle';
const SETTLE_NODE = 'wf2g-settle';
const START_NODE = 'wf2g-start';
const BARRIER_PREFIX = 'wf2g-barrier-';

export interface NativeWorkflowGraph {
  readonly template: GraphTemplateSpec;
  readonly recipes: Readonly<Record<string, DagNode>>;
  /** Dependency levels (prerequisites = depends_on plus on_error source → handler); one level per step when serial. */
  readonly levels: readonly (readonly string[])[];
  /** Barrier node id → the workflow nodes of the fan-out group it joins. */
  readonly joins: Readonly<Record<string, readonly string[]>>;
  /** GRAPH-MAP-GENERAL — workflow `iteration` node → its lowered prep · map · collect graph nodes. An iteration that
   *  shares a fan-out level with other nodes is absent here and keeps the v1 executor body as one branch node. */
  readonly iterationMaps: Readonly<Record<string, IterationMapIds>>;
  /** Slice 2: the workflow's trigger nodes as graph triggers (also written to template.loop.trigger). */
  readonly triggers: WorkflowGraphTriggerPlan;
}

export type NativeWorkflowGraphResult =
  | { readonly ok: true; readonly graph: NativeWorkflowGraph }
  | { readonly ok: false; readonly reason: string };

/** Workflow-level prerequisites the scheduler waits for: data dependencies plus the on_error source of a handler. */
export function workflowPrerequisites(workflow: WorkflowDefinition): Map<string, string[]> {
  return new Map(workflow.nodes.map(node => [node.id, [...new Set([...(node.depends_on ?? []),
    ...workflow.nodes.filter(source => source.on_error === node.id).map(source => source.id)])]] as const));
}

/** Serial order the executor's scheduler produces at concurrency 1: repeatedly the first ready node of the projection order. */
function serialLevels(order: readonly string[], prerequisites: ReadonlyMap<string, readonly string[]>): string[][] | undefined {
  const done = new Set<string>();
  const levels: string[][] = [];
  while (done.size < order.length) {
    const next = order.find(id => !done.has(id) && (prerequisites.get(id) ?? []).every(dep => done.has(dep)));
    if (next === undefined) return undefined;
    done.add(next);
    levels.push([next]);
  }
  return levels;
}

function depthLevels(order: readonly string[], prerequisites: ReadonlyMap<string, readonly string[]>): string[][] | undefined {
  const depth = new Map<string, number>();
  const visit = (id: string, stack: Set<string>): number | undefined => {
    if (depth.has(id)) return depth.get(id);
    if (stack.has(id)) return undefined;
    stack.add(id);
    let level = 0;
    for (const dep of prerequisites.get(id) ?? []) {
      const parent = visit(dep, stack);
      if (parent === undefined) return undefined;
      level = Math.max(level, parent + 1);
    }
    stack.delete(id);
    depth.set(id, level);
    return level;
  };
  const levels: string[][] = [];
  for (const id of order) {
    const level = visit(id, new Set());
    if (level === undefined) return undefined;
    (levels[level] ??= []).push(id);
  }
  return levels.map(level => order.filter(id => level.includes(id)));
}

/** Lower a validated workflow to a runGraph-executable template. Pure: no YAML is written and nothing runs. */
export function workflowToNativeGraph(workflow: WorkflowDefinition, graphSide: WorkflowGraphSideTriggers = {}): NativeWorkflowGraphResult {
  const projection = workflowToGraph(workflow);
  if (!projection.ok) return projection;
  const order = projection.graph.template.nodes.map(node => node.nodeId);
  const reserved = order.find(id => id === 'done' || id === 'failed' || id.startsWith('wf2g-'));
  if (reserved) return { ok: false, reason: `reserved node id: ${reserved}` };
  const prerequisites = workflowPrerequisites(workflow);
  const concurrency = projection.graph.concurrency;
  const levels = concurrency > 1 ? depthLevels(order, prerequisites) : serialLevels(order, prerequisites);
  if (!levels) return { ok: false, reason: 'invalid topology' };

  const nodes: GraphNodeSpec[] = order.map(id => ({ nodeId: id, kind: 'agent', recipe: `handler:${NODE_HANDLER}`, maxVisits: 1 }));
  const edges: GraphEdgeSpec[] = [];
  const joins: Record<string, readonly string[]> = Object.create(null);
  const iterationMaps: Record<string, IterationMapIds> = Object.create(null);
  const barrier = (): string => {
    const id = `${BARRIER_PREFIX}${Object.keys(joins).length + 1}`;
    nodes.push({ nodeId: id, kind: 'agent', recipe: `handler:${BARRIER_HANDLER}`, maxVisits: 1 });
    joins[id] = [];
    return id;
  };
  // A cursor is the single node whose exit decides the next step. A handled failure continues; an unhandled one ends the run.
  let entryNode: string | undefined;
  let cursor: string | undefined;
  const link = (to: string): void => {
    if (cursor === undefined) { entryNode = to; cursor = to; return; }
    const fail = Object.hasOwn(joins, cursor) || !workflowFailureContinues(workflow, cursor) ? 'failed' : to;
    edges.push({ from: cursor, on: 'outcome', map: { ok: to, skipped: to, fail } });
    cursor = to;
  };
  for (const level of levels) {
    const single = level.length === 1 ? level[0]! : undefined;
    const singleRecipe = single === undefined ? undefined : projection.graph.recipes[single];
    if (single !== undefined && singleRecipe && isIterationNode(singleRecipe)) {
      // GRAPH-MAP-GENERAL: the iteration becomes prep → map(child runs) → collect; collect keeps the workflow node id.
      const lowered = lowerIterationToMap(single, singleRecipe);
      link(lowered.ids.prep);
      nodes.splice(nodes.findIndex(node => node.nodeId === single), 1, ...lowered.nodes);
      edges.push(...lowered.edges);
      cursor = lowered.ids.collect;
      iterationMaps[single] = lowered.ids;
      continue;
    }
    if (single !== undefined) { link(single); continue; }
    if (cursor === undefined) {
      nodes.push({ nodeId: START_NODE, kind: 'gate', recipe: 'none', maxVisits: 1 });
      entryNode = START_NODE;
      cursor = START_NODE;
    } else if (!Object.hasOwn(joins, cursor) || joins[cursor]!.length) {
      // runGraph requires a join to declare ok/fail exits, so a join never forks the next level itself.
      link(barrier());
    }
    const join = barrier();
    joins[join] = level;
    edges.push({ from: cursor, on: 'outcome', branches: { ok: level }, join });
    cursor = join;
  }
  link(SETTLE_NODE);
  nodes.push({ nodeId: SETTLE_NODE, kind: 'agent', recipe: `handler:${SETTLE_HANDLER}`, maxVisits: 1 });
  // 출처: #41138 — 터미널 게이트는 한 번만 닿는다(투영 노드와 같은 max_visits 1)
  for (const nodeId of TERMINALS) nodes.push({ nodeId, kind: 'gate', recipe: 'none', maxVisits: 1 });
  edges.push({ from: SETTLE_NODE, on: 'outcome', map: { ok: 'done', fail: 'failed' } });
  const triggers = workflowGraphTriggerPlan(workflow, graphSide);
  const loopTrigger = { ...(triggers.cron === undefined ? {} : { cron: triggers.cron }),
    ...(triggers.events.length ? { events: triggers.events } : {}) };
  const template: GraphTemplateSpec = {
    graphId: `wf2g-${workflow.name}`, version: 1, entryNode: entryNode!, terminalNodes: [...TERMINALS],
    ...(concurrency > 1 ? { maxParallelNodes: concurrency } : {}), nodes, edges,
    ...(Object.keys(loopTrigger).length ? { loop: { trigger: loopTrigger } } : {}),
  };
  return { ok: true, graph: { template, recipes: projection.graph.recipes, levels, joins, iterationMaps, triggers } };
}

/** Serialize the IR to the graph YAML runGraph loads (snake_case keys). */
export function nativeWorkflowGraphYaml(template: GraphTemplateSpec): string {
  return stringifyYaml({
    graph_id: template.graphId, version: template.version, entry_node: template.entryNode,
    terminal_nodes: template.terminalNodes,
    ...(template.maxParallelNodes === undefined ? {} : { max_parallel_nodes: template.maxParallelNodes }),
    nodes: template.nodes.map(node => ({ node_id: node.nodeId, kind: node.kind, recipe: node.recipe, max_visits: node.maxVisits,
      ...(node.call === undefined ? {} : { call: node.call }),
      ...(node.budget === undefined ? {} : { budget: { inner_steps: node.budget.innerSteps } }),
      ...(node.contract === undefined ? {} : { contract: { inputs: node.contract.inputs, tools: node.contract.tools, outputs: node.contract.outputs } }),
      ...(node.input === undefined ? {} : { input: node.input }) })),
    edges: template.edges.map(edge => ({ from: edge.from,
      ...(edge.to === undefined ? {} : { to: edge.to }), ...(edge.on === undefined ? {} : { on: edge.on }),
      ...(edge.map === undefined ? {} : { map: edge.map }), ...(edge.branches === undefined ? {} : { branches: edge.branches }),
      ...(edge.join === undefined ? {} : { join: edge.join }) })),
    ...(template.loop?.trigger ? { loop: { trigger: { ...template.loop.trigger } } } : {}),
  });
}

type WorkflowEnvelope = { readonly workflowNode: string; readonly output?: NodeOutput; readonly skipped?: string };

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Workflow node envelopes visible in the graph ledger outputs, including those re-published by fan-out barriers. */
function ledgerEnvelopes(outputs: Readonly<Record<string, unknown>>): Map<string, WorkflowEnvelope> {
  const found = new Map<string, WorkflowEnvelope>();
  const take = (value: unknown): void => {
    const envelope = asRecord(value);
    if (typeof envelope?.workflowNode === 'string') found.set(envelope.workflowNode, envelope as unknown as WorkflowEnvelope);
  };
  for (const record of Object.values(outputs)) {
    const result = asRecord(asRecord(record)?.result);
    take(result);
    for (const inner of Object.values(asRecord(result?.joined) ?? {})) take(inner);
  }
  return found;
}

function settledOutputs(envelopes: ReadonlyMap<string, WorkflowEnvelope>): Record<string, NodeOutput> {
  const outputs: Record<string, NodeOutput> = {};
  for (const [id, envelope] of envelopes) if (envelope.output) outputs[id] = envelope.output;
  return outputs;
}

export interface NativeWorkflowHandlerOptions {
  readonly graph: NativeWorkflowGraph;
  readonly opts: RunWorkflowOpts;
  readonly deps: WorkflowDeps;
  readonly artifactsDir: string;
  /** Pre-populated upstream outputs (e.g. from `fromNode` + `previousOutputs`). */
  readonly seedOutputs?: Readonly<Record<string, NodeOutput>>;
  /** Optional back-pressure & failure short-circuit hook invoked before starting a new node. Returns abort error if run already aborted. */
  readonly beforeDispatch?: (nodeId: string) => Promise<string | undefined>;
  /** Observes each workflow node the graph runner dispatches (executed or skipped), in dispatch order. */
  readonly onDispatch?: (nodeId: string) => void;
  readonly onNodeStart?: (nodeId: string, nodeType: string, childRunId?: string) => void;
  readonly onNodeSkipped?: (nodeId: string, reason: string) => void;
  readonly onNodeDone?: (nodeId: string, result: NodeOutput, blockedReason?: string) => void;
}

/** The in-process registry that lets runGraph execute a native workflow graph. */
export function createWorkflowNodeHandlers(options: NativeWorkflowHandlerOptions): InProcessHandlerRegistry {
  const { graph, opts, deps, artifactsDir } = options;
  const seedOutputs = options.seedOutputs ?? {};
  const workflowIds = graph.template.nodes
    .filter(node => Object.hasOwn(graph.recipes, node.nodeId))
    .map(node => graph.recipes[node.nodeId]!.id);
  const nodeById = new Map(Object.values(graph.recipes).map(recipe => [recipe.id, recipe] as const));
  const blockedReasons = new Map<string, string>();
  const node: InProcessHandler = async context => {
    const recipe = graph.recipes[context.nodeId];
    if (!recipe) return { ok: false, outcome: 'fail', error: `not a workflow node: ${context.nodeId}` };
    const wfId = recipe.id;
    const abortError = await options.beforeDispatch?.(wfId);
    if (abortError) return { ok: false, outcome: 'fail', error: abortError };
    options.onDispatch?.(wfId);
    const combinedOutputs: Record<string, NodeOutput> = { ...seedOutputs, ...settledOutputs(ledgerEnvelopes(context.outputs)) };
    const skipReason = evaluateWorkflowNodeSkip(recipe, opts, combinedOutputs);
    if (skipReason) {
      options.onNodeSkipped?.(wfId, skipReason);
      return { ok: true, outcome: 'skipped', result: { workflowNode: wfId, skipped: skipReason } };
    }
    const childRunId = subworkflowChildRunId(recipe, opts);
    options.onNodeStart?.(wfId, variantOf(recipe), childRunId);
    const ctx = buildWorkflowNodeContext(recipe, opts, artifactsDir, combinedOutputs);
    const step = await executeWorkflowNodeBody(recipe, ctx, opts, deps, childRunId);
    if (step.blockedReason) blockedReasons.set(wfId, step.blockedReason);
    options.onNodeDone?.(wfId, step.result, step.blockedReason);
    const failPrefix = step.blockedReason ? `node '${wfId}' blocked: ${step.blockedReason}` : (step.result.error ?? '(no error message)');
    return {
      ok: step.result.ok,
      outcome: step.result.ok ? 'ok' : 'fail',
      result: { workflowNode: wfId, output: step.result },
      ...(step.result.ok ? {} : { error: failPrefix }),
    };
  };
  const barrier: InProcessHandler = context => {
    const envelopes = ledgerEnvelopes(context.outputs);
    const group = (graph.joins[context.nodeId] ?? []).map(id => graph.recipes[id]?.id ?? id);
    const missing = group.filter(id => !envelopes.has(id));
    const failed = group.filter(id => envelopes.get(id)?.output?.ok === false && !workflowFailureContinues(opts.workflow, id));
    const joined = Object.fromEntries(group.flatMap(id => envelopes.has(id) ? [[id, envelopes.get(id)!]] : []));
    if (missing.length !== 0 || failed.length !== 0) {
      const id = failed[0] ?? missing[0]!;
      const blocked = blockedReasons.get(id);
      const errText = blocked
        ? `node '${id}' blocked: ${blocked}`
        : `node '${id}' failed: ${envelopes.get(id)?.output?.error ?? 'branch recorded no workflow output'}`;
      return { ok: false, outcome: 'fail', result: { joined }, error: errText };
    }
    return { ok: true, outcome: 'ok', result: { joined } };
  };
  const settle: InProcessHandler = context => {
    const outputs = { ...seedOutputs, ...settledOutputs(ledgerEnvelopes(context.outputs)) };
    const unhandled = findUnhandledFailure(workflowIds, nodeById, outputs, Boolean(opts.onlyNode));
    if (!unhandled) return { ok: true, outcome: 'ok' };
    const blocked = blockedReasons.get(unhandled);
    const errText = blocked
      ? `node '${unhandled}' blocked: ${blocked}`
      : `node '${unhandled}' failed: ${outputs[unhandled]!.error ?? '(no error message)'}`;
    return { ok: false, outcome: 'fail', error: errText };
  };
  const iteration = createIterationMapHandlers({
    opts, deps, artifactsDir,
    recipeOf: id => (Object.hasOwn(graph.recipes, id) ? graph.recipes[id] : undefined),
    workflowOutputs: ledger => ({ ...seedOutputs, ...settledOutputs(ledgerEnvelopes(ledger)) }),
    recordBlocked: (id, reason) => { blockedReasons.set(id, reason); },
    ...(options.beforeDispatch ? { beforeDispatch: options.beforeDispatch } : {}),
    ...(options.onDispatch ? { onDispatch: options.onDispatch } : {}),
    ...(options.onNodeStart ? { onNodeStart: options.onNodeStart } : {}),
    ...(options.onNodeSkipped ? { onNodeSkipped: options.onNodeSkipped } : {}),
    ...(options.onNodeDone ? { onNodeDone: options.onNodeDone } : {}),
  });
  return { ...iteration, [NODE_HANDLER]: node, [BARRIER_HANDLER]: barrier, [SETTLE_HANDLER]: settle };
}

export interface NativeWorkflowRun {
  readonly ok: boolean;
  readonly state: GraphRunState;
  readonly graph: NativeWorkflowGraph;
  /** Executed workflow nodes (skipped nodes are absent, as in the executor's outputs). */
  readonly outputs: Record<string, NodeOutput>;
  readonly skipped: Record<string, string>;
  /** Workflow node ids (executed or skipped) in the order the graph runner dispatched them. */
  readonly dispatchOrder: readonly string[];
}

/** Run a workflow natively through runGraph in an isolated graph state root. */
export async function runWorkflowGraphNative(options: {
  readonly workflow: WorkflowDefinition;
  readonly arguments: string;
  readonly artifactsDir: string;
  readonly deps: WorkflowDeps;
  /** Graph state root; a temporary one is created and removed when omitted. */
  readonly root?: string;
  readonly mode?: RunWorkflowOpts['mode'];
}): Promise<NativeWorkflowRun> {
  const lowered = workflowToNativeGraph(options.workflow);
  if (!lowered.ok) throw new Error(`WF2G native lowering failed: ${lowered.reason}`);
  const graph = lowered.graph;
  const ownedRoot = options.root === undefined ? mkdtempSync(join(tmpdir(), 'wf2g-native-')) : undefined;
  const root = options.root ?? ownedRoot!;
  try {
    const graphDir = join(root, 'graph-src');
    const graphPath = writeNativeWorkflowGraph(graph, graphDir);
    if (Object.keys(graph.iterationMaps).length !== 0) writeIterationItemUnit(graphDir);
    const dispatchOrder: string[] = [];
    const opts: RunWorkflowOpts = { workflow: options.workflow, arguments: options.arguments,
      artifactsDir: options.artifactsDir, persistRun: false, ...(options.mode ? { mode: options.mode } : {}) };
    const state = await runGraph(graphPath, {
      input: { arguments: options.arguments, artifactsDir: options.artifactsDir },
      quiet: true,
      deps: { root, inProcessHandlers: createWorkflowNodeHandlers({ graph, opts, deps: options.deps,
        artifactsDir: options.artifactsDir, onDispatch: id => dispatchOrder.push(id) }) },
    });
    return nativeWorkflowRunFromState(state, graph, dispatchOrder);
  } finally {
    if (ownedRoot) rmSync(ownedRoot, { recursive: true, force: true });
  }
}

/** Unified graph-native workflow runner (WF-CALLERS-RETIRE): replaces the retired executor.ts DAG loop.
 *  Executes every workflow natively via runGraph while preserving the full WorkflowEvent wire contract,
 *  CLI/SSE streaming, runDir persistence, fromNode/onlyNode selection, dryRun, and concurrency semantics. */
export async function* runWorkflowViaGraph(
  opts: RunWorkflowOpts,
  deps: WorkflowDeps,
): AsyncGenerator<WorkflowEvent, Record<string, NodeOutput>, unknown> {
  const runId = opts.runId ?? generateRunId();
  const mode = opts.mode ?? (opts.onlyNode ? 'only' : opts.fromNode ? 'from' : 'full');
  const runDir = resolveRunDir(opts, runId);
  const artifactsDir = opts.artifactsDir ?? join(runDir ?? join(tmpdir(), `wf-artifacts-${runId}`), 'artifacts');
  ensureDir(artifactsDir);
  const shouldPersist = opts.persistRun ?? runDir !== null;
  const startedAt = Date.now();
  if (shouldPersist && runDir) {
    ensureDir(join(runDir, 'nodes'));
    persistRunHeader(runDir, {
      runId,
      workflowName: opts.workflow.name,
      arguments: opts.arguments,
      startedAt,
      mode,
    });
  }

  yield { type: 'workflow_start', workflow: opts.workflow.name, runId, mode };

  const outputs: Record<string, NodeOutput> = {};
  if (opts.workflow.nodes.length === 0) {
    if (shouldPersist && runDir) {
      persistRunFinal(runDir, {
        runId, workflowName: opts.workflow.name, arguments: opts.arguments,
        startedAt, mode, ok: true, outputs, completedAt: Date.now(),
      });
    }
    yield { type: 'workflow_done', outputs, mode };
    return outputs;
  }

  const projection = workflowToGraph(opts.workflow);
  if (!projection.ok) {
    if (shouldPersist && runDir) {
      persistRunFinal(runDir, {
        runId, workflowName: opts.workflow.name, arguments: opts.arguments,
        startedAt, mode, ok: false, error: projection.reason, outputs, completedAt: Date.now(),
      });
    }
    yield { type: 'workflow_failed', error: projection.reason, partial: outputs, mode };
    return outputs;
  }

  const fullOrder = projection.graph.template.nodes.map(n => n.nodeId);
  const fullNodeById = new Map(Object.entries(projection.graph.recipes));
  const notFound = -1;
  const startIndex = opts.fromNode ? fullOrder.indexOf(opts.fromNode) : 0;
  if (startIndex === notFound || (opts.onlyNode && !fullNodeById.has(opts.onlyNode))) {
    yield { type: 'workflow_failed', error: 'unknown selected node', partial: outputs, mode };
    return outputs;
  }

  const seedOutputs: Record<string, NodeOutput> = {};
  if (opts.fromNode) {
    const upstream = fullOrder.slice(0, startIndex);
    if (!opts.previousOutputs || upstream.some(id => opts.previousOutputs?.[id] === undefined)) {
      const error = 'source run missing upstream outputs';
      if (shouldPersist && runDir) {
        persistRunFinal(runDir, {
          runId, workflowName: opts.workflow.name, arguments: opts.arguments,
          startedAt, mode, ok: false, error, outputs, completedAt: Date.now(),
        });
      }
      yield { type: 'workflow_failed', error, partial: outputs, mode };
      return outputs;
    }
    for (const id of upstream) {
      outputs[id] = opts.previousOutputs[id]!;
      seedOutputs[id] = opts.previousOutputs[id]!;
    }
  }

  const selectedOrder = opts.onlyNode ? [opts.onlyNode] : fullOrder.slice(startIndex);
  const selectedSet = new Set(selectedOrder);
  const slicedNodes: DagNode[] = selectedOrder.map(id => {
    const orig = fullNodeById.get(id)!;
    const filteredDeps = orig.depends_on?.filter(dep => selectedSet.has(dep));
    const filteredOnError = orig.on_error && selectedSet.has(orig.on_error) ? orig.on_error : undefined;
    return {
      ...orig,
      ...(filteredDeps && filteredDeps.length !== 0 ? { depends_on: filteredDeps } : { depends_on: undefined }),
      ...(filteredOnError ? { on_error: filteredOnError } : { on_error: undefined }),
    } as DagNode;
  });
  const slicedWorkflow: WorkflowDefinition = {
    ...opts.workflow,
    nodes: slicedNodes,
  };
  const isReservedGraphId = (id: string): boolean => id === 'done' || id === 'failed' || id.startsWith('wf2g-');
  const aliasByWorkflowId = new Map<string, string>();
  const usedGraphIds = new Set(selectedOrder.filter(id => !isReservedGraphId(id)));
  for (const id of selectedOrder) {
    if (!isReservedGraphId(id)) {
      aliasByWorkflowId.set(id, id);
      continue;
    }
    let candidate = `node__${id}`;
    let suffix = 1;
    while (usedGraphIds.has(candidate) || isReservedGraphId(candidate)) {
      candidate = `node__${id}_${suffix}`;
      suffix++;
    }
    usedGraphIds.add(candidate);
    aliasByWorkflowId.set(id, candidate);
  }
  const hasAliased = selectedOrder.some(id => aliasByWorkflowId.get(id) !== id);
  const loweringWorkflow: WorkflowDefinition = hasAliased
    ? {
        ...slicedWorkflow,
        nodes: slicedNodes.map(node => ({
          ...node,
          id: aliasByWorkflowId.get(node.id)!,
          ...(node.depends_on ? { depends_on: node.depends_on.map(dep => aliasByWorkflowId.get(dep) ?? dep) } : {}),
          ...(node.on_error ? { on_error: aliasByWorkflowId.get(node.on_error) ?? node.on_error } : {}),
        })) as DagNode[],
      }
    : slicedWorkflow;
  const lowered = workflowToNativeGraph(loweringWorkflow);
  if (!lowered.ok) {
    if (shouldPersist && runDir) {
      persistRunFinal(runDir, {
        runId, workflowName: opts.workflow.name, arguments: opts.arguments,
        startedAt, mode, ok: false, error: lowered.reason, outputs, completedAt: Date.now(),
      });
    }
    yield { type: 'workflow_failed', error: lowered.reason, partial: outputs, mode };
    return outputs;
  }
  const loweredGraph: NativeWorkflowGraph = hasAliased
    ? {
        ...lowered.graph,
        recipes: Object.fromEntries(slicedNodes.map(node => [aliasByWorkflowId.get(node.id)!, node])),
      }
    : lowered.graph;

  // Event queue with consumer-pull back-pressure after node_done so queued sibling branches
  // observe unhandled failures before starting when the event consumer pauses.
  const queue: WorkflowEvent[] = [];
  let finished = false;
  let wakeConsumer: (() => void) | undefined;
  let pausedAfterDone = false;
  const dispatchWaiters: Array<() => void> = [];
  let abortedError: string | undefined;
  let firstUnhandledError: string | undefined;
  const blockedReasons = new Map<string, string>();

  const pushEvent = (event: WorkflowEvent): void => {
    queue.push(event);
    if (event.type === 'node_done') pausedAfterDone = true;
    const w = wakeConsumer;
    wakeConsumer = undefined;
    w?.();
  };
  const releaseDispatchWaiters = (): void => {
    pausedAfterDone = false;
    while (dispatchWaiters.length !== 0) dispatchWaiters.shift()!();
  };

  const ownedRoot = mkdtempSync(join(tmpdir(), 'wf2g-run-'));
  const graphDir = join(ownedRoot, 'graph-src');
  mkdirSync(graphDir, { recursive: true });
  writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n');
  const graphPath = join(graphDir, `${lowered.graph.template.graphId}.yaml`);
  writeFileSync(graphPath, nativeWorkflowGraphYaml(lowered.graph.template));
  if (Object.keys(lowered.graph.iterationMaps).length !== 0) writeIterationItemUnit(graphDir);

  const slicedOpts: RunWorkflowOpts = { ...opts, workflow: slicedWorkflow, mode };
  const slicedNodeById = new Map(slicedNodes.map(n => [n.id, n] as const));

  const runnerPromise = (async () => {
    try {
      const state = await runGraph(graphPath, {
        input: { arguments: opts.arguments, artifactsDir },
        quiet: true,
        deps: {
          root: ownedRoot,
          inProcessHandlers: createWorkflowNodeHandlers({
            graph: loweredGraph,
            opts: slicedOpts,
            deps,
            artifactsDir,
            seedOutputs,
            beforeDispatch: async () => {
              if (pausedAfterDone && !abortedError) {
                await new Promise<void>(resolve => { dispatchWaiters.push(resolve); });
              }
              return abortedError;
            },
            onNodeStart: (nodeId, nodeType, childRunId) => {
              pushEvent({ type: 'node_start', nodeId, nodeType, mode, ...(childRunId ? { childRunId } : {}) });
            },
            onNodeSkipped: (nodeId, reason) => {
              pushEvent({ type: 'node_skipped', nodeId, reason, mode });
            },
            onNodeDone: (nodeId, result, blockedReason) => {
              outputs[nodeId] = result;
              if (blockedReason) blockedReasons.set(nodeId, blockedReason);
              if (shouldPersist && runDir) persistNodeOutput(runDir, nodeId, result);
              if (!result.ok && !firstUnhandledError && !workflowFailureContinues(slicedWorkflow, nodeId)) {
                firstUnhandledError = blockedReason
                  ? `node '${nodeId}' blocked: ${blockedReason}`
                  : `node '${nodeId}' failed: ${result.error ?? '(no error message)'}`;
                abortedError = firstUnhandledError;
              }
              pushEvent({
                type: 'node_done',
                nodeId,
                result,
                mode,
                ...(result.childRunId ? { childRunId: result.childRunId } : {}),
              });
            },
          }),
        },
      });
      const unhandled = findUnhandledFailure(selectedOrder, slicedNodeById, outputs, Boolean(opts.onlyNode));
      const unhandledBlocked = unhandled ? blockedReasons.get(unhandled) : undefined;
      const failure = firstUnhandledError
        ?? (unhandled
          ? (unhandledBlocked
            ? `node '${unhandled}' blocked: ${unhandledBlocked}`
            : `node '${unhandled}' failed: ${outputs[unhandled]!.error ?? '(no error message)'}`)
          : undefined)
        ?? (state.status !== 'done' ? `workflow graph ended with status '${state.status}'` : undefined);
      if (failure) {
        if (shouldPersist && runDir) {
          persistRunFinal(runDir, {
            runId, workflowName: opts.workflow.name, arguments: opts.arguments,
            startedAt, mode, ok: false, error: failure, outputs, completedAt: Date.now(),
          });
        }
        pushEvent({ type: 'workflow_failed', error: failure, partial: outputs, mode });
      } else {
        if (shouldPersist && runDir) {
          persistRunFinal(runDir, {
            runId, workflowName: opts.workflow.name, arguments: opts.arguments,
            startedAt, mode, ok: true, outputs, completedAt: Date.now(),
          });
        }
        pushEvent({ type: 'workflow_done', outputs, mode });
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (shouldPersist && runDir) {
        persistRunFinal(runDir, {
          runId, workflowName: opts.workflow.name, arguments: opts.arguments,
          startedAt, mode, ok: false, error: msg, outputs, completedAt: Date.now(),
        });
      }
      pushEvent({ type: 'workflow_failed', error: msg, partial: outputs, mode });
    } finally {
      finished = true;
      releaseDispatchWaiters();
      const w = wakeConsumer;
      wakeConsumer = undefined;
      w?.();
      rmSync(ownedRoot, { recursive: true, force: true });
    }
  })();

  try {
    while (true) {
      if (queue.length !== 0) {
        const evt = queue.shift()!;
        yield evt;
        // Consumer resumed after receiving an event: if no more queued events remain, allow next node dispatch.
        if (queue.length === 0) releaseDispatchWaiters();
        continue;
      }
      if (finished) break;
      releaseDispatchWaiters();
      await new Promise<void>(resolve => { wakeConsumer = resolve; });
    }
    await runnerPromise;
  } finally {
    if (!finished) abortedError ??= 'workflow consumer stopped';
    releaseDispatchWaiters();
  }
  return outputs;
}

/** Run a workflow natively through runGraph to completion and collect all WorkflowEvents. */
export async function runWorkflowViaGraphToCompletion(
  opts: RunWorkflowOpts,
  deps: WorkflowDeps,
): Promise<{ outputs: Record<string, NodeOutput>; events: WorkflowEvent[]; ok: boolean }> {
  const events: WorkflowEvent[] = [];
  const gen = runWorkflowViaGraph(opts, deps);
  let outputs: Record<string, NodeOutput> = {};
  let ok = true;
  while (true) {
    const next = await gen.next();
    if (next.done) {
      outputs = next.value;
      break;
    }
    events.push(next.value);
    if (next.value.type === 'workflow_failed') ok = false;
  }
  return { outputs, events, ok };
}

/** Write the native graph YAML (and the empty recipes file runGraph expects beside it); returns the graph path. */
export function writeNativeWorkflowGraph(graph: NativeWorkflowGraph, directory: string): string {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'recipes.yaml'), '{}\n');
  const graphPath = join(directory, `${graph.template.graphId}.yaml`);
  writeFileSync(graphPath, nativeWorkflowGraphYaml(graph.template));
  return graphPath;
}

/** Read the workflow results back out of a native graph run's ledger (main path plus fan-out branches). */
export function nativeWorkflowRunFromState(state: GraphRunState, graph: NativeWorkflowGraph,
  dispatchOrder: readonly string[]): NativeWorkflowRun {
  const ledger: Record<string, unknown> = Object.create(null);
  for (const record of state.nodes) ledger[record.nodeId] = parseJson(record.output);
  for (const fanout of Object.values(state.fanOuts ?? {})) for (const [id, branch] of Object.entries(fanout.branches))
    if (branch.output !== undefined) ledger[id] = parseJson(branch.output);
  const envelopes = ledgerEnvelopes(ledger);
  const skipped: Record<string, string> = {};
  for (const [id, envelope] of envelopes) if (envelope.skipped !== undefined) skipped[id] = envelope.skipped;
  return { ok: state.status === 'done', state, graph, outputs: settledOutputs(envelopes), skipped, dispatchOrder };
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const lines = raw.trim().split('\n');
  const startIdx = lines.length - 1;
  for (let index = startIdx; index !== -1; index--) {
    try { return JSON.parse(lines[index]!); } catch { /* not the structured line */ }
  }
  return raw;
}
