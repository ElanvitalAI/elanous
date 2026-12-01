// GRAPH-MAP-GENERAL — a workflow `iteration` node lowers to a graph `map` that runGraph itself executes.
//
//   <prep>  wf2g-iter-<id>   handler: skip rules · item list (same interpolation as the v1 executor) · node_start
//   <map>   wf2g-map-<id>    subgraph `call: wf2g-iteration-item@^1` with a dynamic child-run map over <prep>.result
//                            (max_parallel = iteration.max_parallel ?? 1 · fail_fast) — one separate child run per item
//   <id>    collect          handler: index-ordered stdout array · first failure → v1 error text · node_done
//
// The per-item unit runs the same bash body (`$item`/`$index` substituted, then interpolated) through deps.runBash.
// Order of the output array is the item index, never the completion order. A node that needs the v1 gates the map does
// not model (pin · test mode · requires · judgment) keeps the v1 executor body inside the collect step.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import type { InProcessHandler, InProcessHandlerContext } from '../graph-runner/in-process-registry.js';
import type { GraphEdgeSpec, GraphNodeSpec } from '../self-implement/graph-yaml.js';
import { buildWorkflowNodeContext, evaluateWorkflowNodeSkip, executeWorkflowNodeBody, variantOf } from '../workflow-runtime/node-step.js';
import { applyIterationVars, iterationFailureMessage, resolveIterationItems } from '../workflow-runtime/nodes/iteration.js';
import { readWorkflowPin } from '../workflow-runtime/pin-data.js';
import { isIterationNode } from '../workflow-runtime/schema.js';
import type { DagNode, IterationNode, NodeOutput, RunWorkflowOpts, WorkflowDeps } from '../workflow-runtime/types.js';
import { interpolate } from '../workflow-runtime/variables.js';

export const ITERATION_ITEM_UNIT = 'wf2g-iteration-item';
export const ITERATION_PREP_HANDLER = 'workflow-iteration-prep';
export const ITERATION_COLLECT_HANDLER = 'workflow-iteration-collect';
export const ITERATION_ITEM_HANDLER = 'workflow-iteration-item';
/** Child-run input key carrying one item job (`map.as`). */
export const ITERATION_ITEM_ALIAS = 'iteration';
const PREP_PREFIX = 'wf2g-iter-';
const MAP_PREFIX = 'wf2g-map-';
const ITEM_RUN_NODE = 'run';
const ITEM_DONE_NODE = 'done';
const ITEM_FAILED_NODE = 'failed';
const ITEM_OUTPUTS = ['result', 'evidence'] as const;
// 출처: src/workflow-runtime/nodes/iteration.ts v1 — 창을 선언하지 않으면 한 번에 하나씩(순차) 돈다
const sequentialWindow = 1;
// 출처: wf2g-iteration-item 단위 그래프의 걸음 수 — run → done|failed 두 걸음
const itemUnitSteps = 2;
// 출처: #41138 — 낮춘 workflow 노드는 런마다 한 번만 닿는다(투영 노드와 같은 max_visits 1)
const singleVisit = 1;
// 출처: call 판 `wf2g-iteration-item@^1` 과 맞춘 단위 판
const itemUnitVersion = 1;

export interface IterationMapIds {
  readonly prep: string;
  readonly map: string;
  readonly collect: string;
}

export function iterationMapIds(graphNodeId: string): IterationMapIds {
  return { prep: `${PREP_PREFIX}${graphNodeId}`, map: `${MAP_PREFIX}${graphNodeId}`, collect: graphNodeId };
}

/** The map window an iteration node declares (1 = sequential, the v1 order). */
export function iterationWindow(node: IterationNode): number {
  return node.iteration.max_parallel ?? sequentialWindow;
}

/** One item job as the prep step publishes it: the fully substituted body, bound to its index. */
export interface IterationItemJob {
  readonly node: string;
  readonly index: number;
  readonly body: string;
}

/** Graph nodes and internal edges for one lowered iteration. The caller links into `prep` and continues from `collect`. */
export function lowerIterationToMap(graphNodeId: string, node: IterationNode): {
  readonly nodes: readonly GraphNodeSpec[];
  readonly edges: readonly GraphEdgeSpec[];
  readonly ids: IterationMapIds;
} {
  const ids = iterationMapIds(graphNodeId);
  const mapSpec = {
    over: `$${ids.prep}.result`,
    as: ITERATION_ITEM_ALIAS,
    maxParallel: iterationWindow(node),
    failFast: true,
    call: `${ITERATION_ITEM_UNIT}@^${itemUnitVersion}`,
  };
  const nodes: GraphNodeSpec[] = [
    { nodeId: ids.prep, kind: 'agent', recipe: `handler:${ITERATION_PREP_HANDLER}`, maxVisits: singleVisit },
    {
      nodeId: ids.map, kind: 'subgraph', recipe: 'none', maxVisits: singleVisit, call: mapSpec.call,
      budget: { innerSteps: itemUnitSteps },
      contract: { inputs: [ITERATION_ITEM_ALIAS], tools: 'bash', outputs: [...ITEM_OUTPUTS] },
      input: { __graphV2MapChildRuns: mapSpec },
    },
    { nodeId: ids.collect, kind: 'agent', recipe: `handler:${ITERATION_COLLECT_HANDLER}`, maxVisits: singleVisit },
  ];
  const edges: GraphEdgeSpec[] = [
    { from: ids.prep, on: 'outcome', map: { ok: ids.map, fail: 'failed' } },
    // Every unit exit (and a map execution error, which ends `failed`) reaches collect; collect owns the workflow verdict.
    { from: ids.map, on: 'outcome', map: { done: ids.collect, failed: ids.collect } },
  ];
  return { nodes, edges, ids };
}

/** Per-item unit graph (v1 YAML) written next to the lowered workflow graph so the runner resolves the `call:`. */
export function iterationItemUnitYaml(): string {
  return stringifyYaml({
    graph_id: ITERATION_ITEM_UNIT,
    version: itemUnitVersion,
    entry_node: ITEM_RUN_NODE,
    terminal_nodes: [ITEM_DONE_NODE, ITEM_FAILED_NODE],
    unit: { inputs: [ITERATION_ITEM_ALIAS], outputs: [...ITEM_OUTPUTS], exits: [ITEM_DONE_NODE, ITEM_FAILED_NODE] },
    nodes: [
      { node_id: ITEM_RUN_NODE, kind: 'agent', recipe: `handler:${ITERATION_ITEM_HANDLER}`, max_visits: singleVisit },
      { node_id: ITEM_DONE_NODE, kind: 'gate', recipe: 'none', max_visits: singleVisit },
      { node_id: ITEM_FAILED_NODE, kind: 'observe', recipe: 'none', max_visits: singleVisit },
    ],
    edges: [{ from: ITEM_RUN_NODE, on: 'outcome', map: { ok: ITEM_DONE_NODE, fail: ITEM_FAILED_NODE } }],
  });
}

export function writeIterationItemUnit(graphDir: string): void {
  const unitDir = join(graphDir, 'units', ITERATION_ITEM_UNIT);
  mkdirSync(unitDir, { recursive: true });
  writeFileSync(join(unitDir, 'recipes.yaml'), '{}\n');
  writeFileSync(join(unitDir, `${ITERATION_ITEM_UNIT}.yaml`), iterationItemUnitYaml());
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** v1 gates the map does not model: the collect step runs the v1 executor body for these nodes. */
function needsWorkflowBody(node: DagNode, opts: RunWorkflowOpts): boolean {
  if (node.requires || node.judgment || opts.mode === 'test') return true;
  if (opts.ignorePins) return false;
  try { return readWorkflowPin(opts.workflow.name, node.id) !== null; } catch { return false; }
}

/** Fold the map node's ledger record into the v1 iteration NodeOutput (index order · first failure wins). */
export function collectIterationMapOutput(mapRecord: unknown, durationMs: number): NodeOutput {
  const record = asRecord(mapRecord);
  const children = asRecord(record?.evidence)?.children;
  if (!Array.isArray(children)) {
    const reason = typeof record?.error === 'string' ? record.error : 'map recorded no children';
    return { ok: false, output: [], error: `iteration map failed: ${reason}`, durationMs };
  }
  const ordered = children.map(asRecord).filter((child): child is Record<string, unknown> => child !== undefined)
    .sort((a, b) => Number(a.index) - Number(b.index));
  const collected: string[] = [];
  for (const child of ordered) {
    const index = Number(child.index);
    const result = asRecord(child.result);
    if (child.status === 'done' && typeof result?.stdout === 'string') { collected.push(result.stdout); continue; }
    if (child.status === 'failed' || child.status === 'done') {
      const message = iterationFailureMessage(index, {
        ...(typeof result?.thrown === 'string' ? { thrown: result.thrown } : {}),
        ...(typeof result?.exitCode === 'number' ? { exitCode: result.exitCode } : {}),
        ...(typeof result?.stderr === 'string' ? { stderr: result.stderr } : {}),
        ...(typeof child.error === 'string' ? { fallback: child.error } : {}),
      });
      return { ok: false, output: collected, error: message, durationMs };
    }
    // `cancelled` children only follow a failure (fail_fast); nothing after it belongs to the output.
    break;
  }
  return { ok: true, output: collected, durationMs };
}

export interface IterationMapHandlerEnv {
  readonly opts: RunWorkflowOpts;
  readonly deps: WorkflowDeps;
  readonly artifactsDir: string;
  /** Workflow recipe for a graph node id (aliases resolved). */
  readonly recipeOf: (graphNodeId: string) => DagNode | undefined;
  /** Upstream workflow outputs visible to this graph step (seed outputs + settled ledger envelopes). */
  readonly workflowOutputs: (ledger: InProcessHandlerContext['outputs']) => Record<string, NodeOutput>;
  readonly recordBlocked: (workflowId: string, reason: string) => void;
  readonly beforeDispatch?: (nodeId: string) => Promise<string | undefined>;
  readonly onDispatch?: (nodeId: string) => void;
  readonly onNodeStart?: (nodeId: string, nodeType: string, childRunId?: string) => void;
  readonly onNodeSkipped?: (nodeId: string, reason: string) => void;
  readonly onNodeDone?: (nodeId: string, result: NodeOutput, blockedReason?: string) => void;
}

/** In-process handlers for lowered iterations: prep · per-item unit body · collect. */
export function createIterationMapHandlers(env: IterationMapHandlerEnv): Readonly<Record<string, InProcessHandler>> {
  const { opts, deps, artifactsDir } = env;
  const iterationOf = (graphNodeId: string): IterationNode | undefined => {
    const recipe = env.recipeOf(graphNodeId);
    return recipe && isIterationNode(recipe) ? recipe : undefined;
  };

  const prep: InProcessHandler = async context => {
    const graphNodeId = context.nodeId.slice(PREP_PREFIX.length);
    const recipe = context.nodeId.startsWith(PREP_PREFIX) ? iterationOf(graphNodeId) : undefined;
    if (!recipe) return { ok: false, outcome: 'fail', error: `not a lowered iteration: ${context.nodeId}` };
    const abortError = await env.beforeDispatch?.(recipe.id);
    if (abortError) return { ok: false, outcome: 'fail', error: abortError };
    env.onDispatch?.(recipe.id);
    const startedAtMs = Date.now();
    const outputs = env.workflowOutputs(context.outputs);
    const skipReason = evaluateWorkflowNodeSkip(recipe, opts, outputs);
    if (skipReason) {
      env.onNodeSkipped?.(recipe.id, skipReason);
      return { ok: true, outcome: 'ok', result: [], evidence: { skipped: skipReason } };
    }
    env.onNodeStart?.(recipe.id, variantOf(recipe));
    if (needsWorkflowBody(recipe, opts)) return { ok: true, outcome: 'ok', result: [], evidence: { startedAtMs, workflowBody: true } };
    try {
      const surface = { arguments: opts.arguments, artifactsDir, outputs };
      const items = resolveIterationItems(interpolate(recipe.iteration.items, surface).text);
      const jobs: IterationItemJob[] = items.map((item, index) => ({
        node: graphNodeId, index, body: interpolate(applyIterationVars(recipe.iteration.body, item, index), surface).text,
      }));
      return { ok: true, outcome: 'ok', result: jobs, evidence: { startedAtMs, itemCount: jobs.length, window: iterationWindow(recipe) } };
    } catch (error) {
      return { ok: true, outcome: 'ok', result: [], evidence: { startedAtMs, error: error instanceof Error ? error.message : String(error) } };
    }
  };

  const item: InProcessHandler = async context => {
    const job = asRecord(asRecord(context.input)?.[ITERATION_ITEM_ALIAS]);
    const recipe = typeof job?.node === 'string' ? iterationOf(job.node) : undefined;
    if (!job || !recipe || typeof job.body !== 'string') return { ok: false, outcome: 'fail', error: 'invalid iteration item job' };
    try {
      const run = await deps.runBash(job.body, { timeoutMs: recipe.idle_timeout, signal: opts.signal, cwd: process.cwd() });
      if (run.exitCode !== 0) {
        return { ok: true, outcome: 'fail', result: { exitCode: run.exitCode, stderr: run.stderr }, evidence: { index: job.index } };
      }
      return { ok: true, outcome: 'ok', result: { stdout: run.stdout }, evidence: { index: job.index } };
    } catch (error) {
      return { ok: true, outcome: 'fail', result: { thrown: error instanceof Error ? error.message : String(error) }, evidence: { index: job.index } };
    }
  };

  const collect: InProcessHandler = async context => {
    const recipe = iterationOf(context.nodeId);
    if (!recipe) return { ok: false, outcome: 'fail', error: `not a lowered iteration: ${context.nodeId}` };
    const ids = iterationMapIds(context.nodeId);
    const prepEvidence = asRecord(asRecord(context.outputs[ids.prep])?.evidence);
    if (typeof prepEvidence?.skipped === 'string') {
      return { ok: true, outcome: 'skipped', result: { workflowNode: recipe.id, skipped: prepEvidence.skipped } };
    }
    const startedAtMs = typeof prepEvidence?.startedAtMs === 'number' ? prepEvidence.startedAtMs : Date.now();
    let result: NodeOutput;
    let blockedReason: string | undefined;
    if (prepEvidence?.workflowBody === true) {
      const outputs = env.workflowOutputs(context.outputs);
      const step = await executeWorkflowNodeBody(recipe, buildWorkflowNodeContext(recipe, opts, artifactsDir, outputs), opts, deps);
      result = step.result;
      blockedReason = step.blockedReason;
    } else if (typeof prepEvidence?.error === 'string') {
      result = { ok: false, output: '', error: prepEvidence.error, durationMs: Date.now() - startedAtMs };
    } else {
      result = collectIterationMapOutput(context.outputs[ids.map], Date.now() - startedAtMs);
    }
    if (blockedReason) env.recordBlocked(recipe.id, blockedReason);
    env.onNodeDone?.(recipe.id, result, blockedReason);
    const failText = blockedReason ? `node '${recipe.id}' blocked: ${blockedReason}` : (result.error ?? '(no error message)');
    return {
      ok: result.ok,
      outcome: result.ok ? 'ok' : 'fail',
      result: { workflowNode: recipe.id, output: result },
      ...(result.ok ? {} : { error: failText }),
    };
  };

  return { [ITERATION_PREP_HANDLER]: prep, [ITERATION_ITEM_HANDLER]: item, [ITERATION_COLLECT_HANDLER]: collect };
}
