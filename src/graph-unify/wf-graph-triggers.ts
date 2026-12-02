import { createHash } from 'node:crypto';
import { dispatchDeclaredGraphExternalEvent, dispatchHookInGraphTrigger, type GraphExternalTriggerDispatchResult,
  type HookInGraphTriggerDanger } from '../graph-runner/graph-events.js';
import type { GraphRunState } from '../graph-runner/runner.js';
import { dispatchGraphTriggerRun } from '../loops/graph-trigger-dispatch.js';
import type { TriggerDecl, TriggerRunInput, TriggerTickDeps } from '../loops/trigger-registry.js';
import type { RunWorkflowOpts, WorkflowDefinition, WorkflowDeps } from '../workflow-runtime/types.js';
import { createWorkflowNodeHandlers, nativeWorkflowRunFromState, workflowToNativeGraph, writeNativeWorkflowGraph,
  type NativeWorkflowGraph, type NativeWorkflowRun } from './wf-graph-native.js';
import { MCP_IN_EVENT_TYPE, type WorkflowGraphSideTriggers, type WorkflowGraphTriggerKind } from './wf-graph-trigger-plan.js';

// WF2G-EXECUTE slice 2 — fire a projected workflow by each of the six trigger kinds (GRAPH-SCHEDULER §1-1).
// Every kind ends in the one entrance `dispatchGraphTriggerRun` with the §1-1 dedupeKey: ②④⑤ through
// `dispatchDeclaredGraphExternalEvent` (the graph's own loop.trigger.events decides), ①③ through the trigger
// registry tick (its runGraph seam is this adapter), ⑥ directly once the release countdown says GO.
// The workflow arguments are the daemon's `{ trigger: <payload>, nodeId }` JSON, so trigger nodes see what they see today.

/** A projected workflow written as a native graph, bound to the roots its trigger runs are recorded in. */
export interface WorkflowGraphTarget {
  readonly workflow: WorkflowDefinition;
  readonly graph: NativeWorkflowGraph;
  readonly graphPath: string;
  readonly deps: WorkflowDeps;
  readonly artifactsDir: string;
  /** Dispatch bindings + leases (graph-trigger-registry.db). */
  readonly registryRoot: string;
  /** Graph run ledger (graph-runs/<graphId>/<runId>.json). */
  readonly stateRoot: string;
  readonly now?: () => number;
}

export function prepareWorkflowGraphTarget(options: {
  readonly workflow: WorkflowDefinition;
  /** Directory the native graph YAML is written to. */
  readonly graphDir: string;
  readonly deps: WorkflowDeps;
  readonly artifactsDir: string;
  readonly registryRoot: string;
  readonly stateRoot: string;
  readonly graphSide?: WorkflowGraphSideTriggers;
  readonly now?: () => number;
}): WorkflowGraphTarget {
  const lowered = workflowToNativeGraph(options.workflow, options.graphSide);
  if (!lowered.ok) throw new Error(`WF2G native lowering failed: ${lowered.reason}`);
  return { workflow: options.workflow, graph: lowered.graph, graphPath: writeNativeWorkflowGraph(lowered.graph, options.graphDir),
    deps: options.deps, artifactsDir: options.artifactsDir, registryRoot: options.registryRoot, stateRoot: options.stateRoot,
    ...(options.now ? { now: options.now } : {}) };
}

export type WorkflowGraphFireDisposition = 'started' | 'resumed' | 'duplicate' | 'busy' | 'ignored' | 'held';

export interface WorkflowGraphFire {
  readonly kind: WorkflowGraphTriggerKind;
  readonly dedupeKey: string;
  /** The `$ARGUMENTS` the workflow ran with (daemon form). */
  readonly arguments: string;
  readonly disposition: WorkflowGraphFireDisposition;
  readonly runId?: string;
  /** Workflow results read from the run ledger; dispatchOrder is empty when this call did not execute nodes. */
  readonly run?: NativeWorkflowRun;
  /** ⑥: the countdown holds that kept the release trigger from firing. */
  readonly holds?: readonly string[];
}

function sourceNode(target: WorkflowGraphTarget, kind: WorkflowGraphTriggerKind, eventType?: string): string | undefined {
  const source = target.graph.triggers.sources.find(entry => entry.kind === kind && (eventType === undefined || entry.eventType === eventType));
  return source?.nodeId;
}

function triggerArguments(payload: Readonly<Record<string, unknown>>, nodeId: string | undefined): string {
  return JSON.stringify({ trigger: payload, ...(nodeId === undefined ? {} : { nodeId }) });
}

function runOptions(target: WorkflowGraphTarget, args: string, dispatchOrder: string[]) {
  const opts: RunWorkflowOpts = { workflow: target.workflow, arguments: args, artifactsDir: target.artifactsDir, persistRun: false };
  return {
    registryRoot: target.registryRoot, stateRoot: target.stateRoot, runRoot: target.stateRoot,
    ...(target.now ? { now: target.now } : {}),
    graphRunOptions: { quiet: true, routeGraphEvents: false, deps: { inProcessHandlers: createWorkflowNodeHandlers({
      graph: target.graph, opts, deps: target.deps, artifactsDir: target.artifactsDir, onDispatch: id => dispatchOrder.push(id) }) } },
  };
}

function settle(target: WorkflowGraphTarget, kind: WorkflowGraphTriggerKind, dedupeKey: string, args: string,
  disposition: WorkflowGraphFireDisposition, runId: string | undefined, state: GraphRunState | undefined,
  dispatchOrder: readonly string[]): WorkflowGraphFire {
  return { kind, dedupeKey, arguments: args, disposition, ...(runId ? { runId } : {}),
    ...(state ? { run: nativeWorkflowRunFromState(state, target.graph, dispatchOrder) } : {}) };
}

/** ①③⑥: straight into `dispatchGraphTriggerRun`. */
async function fireDirect(target: WorkflowGraphTarget, input: { kind: WorkflowGraphTriggerKind; triggerId: string; dedupeKey: string;
  args: string; createRunId?: () => string }): Promise<WorkflowGraphFire> {
  const dispatchOrder: string[] = [];
  const result = await dispatchGraphTriggerRun({ graphId: target.graph.template.graphId, graphPath: target.graphPath,
    triggerId: input.triggerId, dedupeKey: input.dedupeKey,
    payload: { arguments: input.args, artifactsDir: target.artifactsDir } },
  { ...runOptions(target, input.args, dispatchOrder), ...(input.createRunId ? { createRunId: input.createRunId } : {}) });
  const disposition = !result.claimed ? 'busy' : result.mode === 'start' ? 'started' : result.mode === 'resume' ? 'resumed' : 'duplicate';
  return settle(target, input.kind, input.dedupeKey, input.args, disposition, result.registration.runId, result.state, dispatchOrder);
}

/** ②④⑤: through the declared external event ingress, which checks loop.trigger.events before dispatching. */
async function fireDeclared(target: WorkflowGraphTarget, kind: WorkflowGraphTriggerKind, args: string,
  dispatch: (options: ReturnType<typeof runOptions>) => Promise<GraphExternalTriggerDispatchResult>, dedupeKey: string): Promise<WorkflowGraphFire> {
  const dispatchOrder: string[] = [];
  const result = await dispatch(runOptions(target, args, dispatchOrder));
  if (result.disposition === 'ignored') return settle(target, kind, dedupeKey, args, 'ignored', undefined, undefined, dispatchOrder);
  return settle(target, kind, dedupeKey, args, result.disposition, result.runId, result.state, dispatchOrder);
}

/** ① time — dedupeKey `time:<graphId>:<window ISO minute>`; a registry retry attempt n > 1 appends `#n`. */
export function timeTriggerDedupeKey(graphId: string, window: string, attempt?: number): string {
  // 출처: 내부 문서 `GRAPH-SCHEDULER` §1-1 ① — 첫 시도는 문서의 키 그대로, 등록부 재시도(attempt 2~)만 꼬리표
  return `time:${graphId}:${window}${attempt !== undefined && attempt > 1 ? `#${attempt}` : ''}`;
}

/** ③ condition — dedupeKey `cond:<graphId>:<predicate hash>:<window the edge fired in>`. */
export function conditionTriggerDedupeKey(graphId: string, predicate: unknown, window: string, attempt?: number): string {
  // 출처: 내부 문서 `GRAPH-SCHEDULER` §1-1 ③ — 술어 해시(sha256 앞 12자) · 재시도(attempt 2~)만 꼬리표
  const hash = createHash('sha256').update(JSON.stringify(predicate)).digest('hex').slice(0, 12);
  // 출처: 내부 문서 `GRAPH-SCHEDULER` §1-1 ③ — 등록부 재시도(attempt 2~)만 꼬리표
  return `cond:${graphId}:${hash}:${window}${attempt !== undefined && attempt > 1 ? `#${attempt}` : ''}`;
}

/** ① a due cron window of the projected workflow's schedule trigger. */
export async function fireWorkflowTimeTrigger(target: WorkflowGraphTarget, input: { readonly window: string; readonly attempt?: number;
  readonly createRunId?: () => string }): Promise<WorkflowGraphFire> {
  const { cron, timeZone } = target.graph.triggers;
  if (cron === undefined) throw new Error(`workflow ${target.workflow.name} declares no cron schedule trigger`);
  const graphId = target.graph.template.graphId;
  const nodeId = sourceNode(target, 'time');
  const args = triggerArguments({ kind: 'schedule', firedAt: Date.parse(input.window), window: input.window,
    trigger: { type: 'cron', cron, ...(timeZone ? { timezone: timeZone } : {}) } }, nodeId);
  return fireDirect(target, { kind: 'time', triggerId: `time:${graphId}`, dedupeKey: timeTriggerDedupeKey(graphId, input.window, input.attempt),
    args, ...(input.createRunId ? { createRunId: input.createRunId } : {}) });
}

/** ③ a condition edge of the trigger registry (the workflow has no condition node; the registry declaration carries it). */
export async function fireWorkflowConditionTrigger(target: WorkflowGraphTarget, input: { readonly predicate: unknown; readonly window: string;
  readonly reason?: string; readonly attempt?: number; readonly createRunId?: () => string }): Promise<WorkflowGraphFire> {
  const graphId = target.graph.template.graphId;
  const args = triggerArguments({ kind: 'condition', window: input.window, ...(input.reason ? { reason: input.reason } : {}) }, undefined);
  return fireDirect(target, { kind: 'condition', triggerId: `cond:${graphId}`,
    dedupeKey: conditionTriggerDedupeKey(graphId, input.predicate, input.window, input.attempt), args,
    ...(input.createRunId ? { createRunId: input.createRunId } : {}) });
}

/** The trigger registry's runGraph seam for a projected workflow: a cron window fires ①, a condition edge fires ③,
 *  both through `dispatchGraphTriggerRun` with the run id the registry already bound for that window. */
export function workflowTriggerTickRunGraph(target: WorkflowGraphTarget): TriggerTickDeps['runGraph'] {
  return async (decl: TriggerDecl, input: TriggerRunInput, runId: string) => {
    if (decl.graphId !== target.graph.template.graphId) throw new Error(`trigger ${decl.graphId} is not ${target.graph.template.graphId}`);
    const common = { window: input.window, attempt: input.attempt, createRunId: () => runId };
    const fired = decl.condition
      ? await fireWorkflowConditionTrigger(target, { ...common, predicate: decl.condition.predicate, ...(input.reason ? { reason: input.reason } : {}) })
      : await fireWorkflowTimeTrigger(target, common);
    return { status: fired.run?.state.status ?? fired.disposition, runId: fired.runId ?? runId };
  };
}

/** ② an event signal for a workflow discord / telegram / chat trigger — dedupeKey `event:<graphId>:<signature>:<window start>`. */
export async function fireWorkflowEventTrigger(target: WorkflowGraphTarget, input: { readonly type: string; readonly signature: string;
  readonly windowStart: string; readonly at: string; readonly payload: Readonly<Record<string, unknown>> }): Promise<WorkflowGraphFire> {
  const graphId = target.graph.template.graphId;
  const dedupeKey = `event:${graphId}:${input.signature}:${input.windowStart}`;
  const nodeId = sourceNode(target, 'event', input.type);
  const variant = input.type.startsWith('workflow.') ? input.type.slice('workflow.'.length) : input.type;
  const args = triggerArguments({ kind: variant, event: input.payload }, nodeId);
  return fireDeclared(target, 'event', args, options => dispatchDeclaredGraphExternalEvent(target.graphPath,
    { eventId: dedupeKey, type: input.type, dedupeKey, at: input.at, payload: { arguments: args, artifactsDir: target.artifactsDir } }, options), dedupeKey);
}

/** ④ a verified els HOOK-IN request for the workflow's webhook trigger — dedupeKey `hook:<hookName>:<nonce>`. */
export async function fireWorkflowWebhookTrigger(target: WorkflowGraphTarget, input: { readonly hookName: string; readonly nonce: string;
  readonly at: string; readonly body: Readonly<Record<string, unknown>>; readonly danger: HookInGraphTriggerDanger }): Promise<WorkflowGraphFire> {
  const nodeId = sourceNode(target, 'webhook');
  const node = target.workflow.nodes.find(entry => entry.id === nodeId) as { webhookTrigger?: { method: string; path: string } } | undefined;
  const args = triggerArguments({ kind: 'webhook', ...(node?.webhookTrigger ? { method: node.webhookTrigger.method, path: node.webhookTrigger.path } : {}),
    body: JSON.stringify(input.body) }, nodeId);
  const dedupeKey = `hook:${input.hookName}:${input.nonce}`;
  return fireDeclared(target, 'webhook', args, options => dispatchHookInGraphTrigger({ hookName: input.hookName, nonce: input.nonce,
    at: input.at, body: input.body, graphPath: target.graphPath,
    danger: input.danger }, options), dedupeKey);
}

/** ⑤ an MCP tool call / notification (graph-side only: no workflow MCP trigger node exists) — dedupeKey `mcp:<server>:<id>`. */
export async function fireWorkflowMcpTrigger(target: WorkflowGraphTarget, input: { readonly server: string; readonly id: string;
  readonly tool: string; readonly at: string; readonly arguments: Readonly<Record<string, unknown>> }): Promise<WorkflowGraphFire> {
  const dedupeKey = `mcp:${input.server}:${input.id}`;
  const args = triggerArguments({ kind: 'mcp', server: input.server, id: input.id, tool: input.tool, arguments: input.arguments }, undefined);
  return fireDeclared(target, 'mcp', args, options => dispatchDeclaredGraphExternalEvent(target.graphPath,
    { eventId: dedupeKey, type: MCP_IN_EVENT_TYPE, dedupeKey, at: input.at,
      payload: { arguments: args, artifactsDir: target.artifactsDir } }, options), dedupeKey);
}

/** The release countdown verdict (`evaluateCountdown` in scripts/release-loop/release-countdown.ts). */
export interface ReleaseReadyVerdict {
  readonly stage: string;
  readonly go: boolean;
  readonly holds: readonly { readonly code: string }[];
}

/** ⑥ release-ready — fires only when every readiness condition of the stage is GO; dedupeKey `release:<version>:<stage>`. */
export async function fireWorkflowReleaseReadyTrigger(target: WorkflowGraphTarget, input: { readonly version: string;
  readonly verdict: ReleaseReadyVerdict }): Promise<WorkflowGraphFire> {
  const dedupeKey = `release:${input.version}:${input.verdict.stage}`;
  const args = triggerArguments({ kind: 'release', version: input.version, stage: input.verdict.stage }, undefined);
  if (!input.verdict.go)
    return { kind: 'release', dedupeKey, arguments: args, disposition: 'held', holds: input.verdict.holds.map(hold => hold.code) };
  return fireDirect(target, { kind: 'release', triggerId: `release:${target.graph.template.graphId}`, dedupeKey, args });
}
