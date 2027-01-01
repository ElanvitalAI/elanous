// Per-node workflow execution step, skip/gating rules, and run persistence helpers.
// The legacy DAG loop in executor.ts is retired (WF-CALLERS-RETIRE): all workflow execution
// is driven by runGraph via src/graph-unify/wf-graph-native.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { WORKFLOW_CORE_KINDS } from '../graph-kinds/registry.js';
import { checkModelRequires } from '../registry/resolver.js';
import { signalBus } from '../signal-bus/index.js';
import type { ToolPolicy } from '../tool-runtime/tool-policy.js';
import { userIntentLogger } from '../user-intent/index.js';
import { validateJudgmentContract, validateJudgmentVerdict } from './judgment-contract.js';
import { normalizeNodeException } from './node-exception.js';
import { executeApprovalNode } from './nodes/approval.js';
import { executeBashNode } from './nodes/bash.js';
import { executeCftNode } from './nodes/cft.js';
import { executeClassifyNode } from './nodes/classify.js';
import { executeExtractNode } from './nodes/extract.js';
import { executeFilterNode } from './nodes/filter.js';
import { executeHttpRequestNode } from './nodes/http.js';
import { executeIfNode } from './nodes/if.js';
import { executeIterationNode } from './nodes/iteration.js';
import { executeKnowledgeNode } from './nodes/knowledge.js';
import { executePromptNode } from './nodes/prompt.js';
import { executeSetNode } from './nodes/set.js';
import { executeShowroomTemplate } from './showroom-template.js';
import { executeSkillNode } from './nodes/skill.js';
import { executeSubworkflowNode } from './nodes/subworkflow.js';
import { executeSwitchNode } from './nodes/switch.js';
import { executeTaskNode } from './nodes/task.js';
import { executeTemplateNode } from './nodes/template.js';
import {
  executeChatTriggerNode,
  executeDiscordTriggerNode,
  executeManualTriggerNode,
  executeScheduleTriggerNode,
  executeTelegramTriggerNode,
  executeWebhookTriggerNode,
} from './nodes/triggers.js';
import { readWorkflowPin } from './pin-data.js';
import { executePluginKindNode, isPluginKindNode } from './plugin-kind-node.js';
import {
  isApprovalNode,
  isBashNode,
  isCftNode,
  isChatTriggerNode,
  isClassifyNode,
  isDiscordTriggerNode,
  isExtractNode,
  isFilterNode,
  isHttpRequestNode,
  isIfNode,
  isIterationNode,
  isKnowledgeNode,
  isManualTriggerNode,
  isPromptNode,
  isScheduleTriggerNode,
  isSetNode,
  isShowroomNode,
  isSkillNode,
  isSubworkflowNode,
  isSwitchNode,
  isTaskNode,
  isTelegramTriggerNode,
  isTemplateNode,
  isWebhookTriggerNode,
} from './schema.js';
import type {
  DagNode,
  NodeExecContext,
  NodeOutput,
  RunWorkflowOpts,
  WorkflowDefinition,
  WorkflowDeps,
} from './types.js';
import { evaluateWhen } from './variables.js';

export type WorkflowNodeStep =
  | { readonly skipped: string }
  | { readonly result: NodeOutput; readonly blockedReason?: string };

export interface RunHeader {
  readonly runId: string;
  readonly workflowName: string;
  readonly arguments: string;
  readonly startedAt: number;
  readonly mode?: RunWorkflowOpts['mode'];
}

export interface RunFinal extends RunHeader {
  readonly ok: boolean;
  readonly error?: string;
  readonly outputs: Record<string, NodeOutput>;
  readonly completedAt: number;
}

export function dependsOnFailure(
  id: string,
  failedId: string,
  nodeById: ReadonlyMap<string, DagNode>,
  visited = new Set<string>(),
): boolean {
  if (visited.has(id)) return false;
  visited.add(id);
  return (nodeById.get(id)?.depends_on ?? []).some(
    (dep) => dep === failedId || dependsOnFailure(dep, failedId, nodeById, visited),
  );
}

/** First failed node that neither its on_error handler nor a successful all_done consumer absorbed. */
export function findUnhandledFailure(
  selectedOrder: readonly string[],
  nodeById: ReadonlyMap<string, DagNode>,
  outputs: Readonly<Record<string, NodeOutput>>,
  onlyNode = false,
): string | undefined {
  return selectedOrder.find((id) => {
    const node = nodeById.get(id);
    if (!node || !outputs[id] || outputs[id]!.ok) return false;
    const handledByError = !onlyNode && node.on_error && selectedOrder.includes(node.on_error)
      && outputs[node.on_error]?.ok === true;
    const handledByAllDone = selectedOrder.some((next) => nodeById.get(next)?.trigger_rule === 'all_done'
      && dependsOnFailure(next, id, nodeById) && outputs[next]?.ok === true);
    return !handledByError && !handledByAllDone;
  });
}

/** Whether a failure of `id` lets the run continue (an on_error route or an all_done consumer). */
export function workflowFailureContinues(workflow: WorkflowDefinition, id: string): boolean {
  const nodeById = new Map(workflow.nodes.map((node) => [node.id, node] as const));
  const node = nodeById.get(id);
  if (node?.on_error && nodeById.has(node.on_error)) return true;
  return workflow.nodes.some((next) => next.trigger_rule === 'all_done' && dependsOnFailure(next.id, id, nodeById));
}

export function shouldSkipWorkflowNode(
  node: DagNode,
  outputs: Readonly<Record<string, NodeOutput>>,
  errorSources: readonly string[] = [],
): string | null {
  const deps = node.depends_on ?? [];
  if (deps.length !== 0) {
    const rule = node.trigger_rule ?? 'all_success';
    const depResults = deps.map((d) => outputs[d]).filter((o): o is NodeOutput => !!o);
    if (rule === 'all_success') {
      if (depResults.length !== deps.length) return 'dep missing (rule=all_success)';
      if (deps.some((d) => !outputs[d]?.ok && !errorSources.includes(d))) return 'dep failed (rule=all_success)';
    } else if (rule === 'one_success') {
      if (!depResults.some((r) => r.ok) && errorSources.length === 0) return 'no successful dep (rule=one_success)';
    } else if (rule === 'all_done') {
      if (depResults.length !== deps.length) return 'dep not finished (rule=all_done)';
    }
  }
  if (node.when) {
    const ok = evaluateWhen(node.when, {
      arguments: '',
      artifactsDir: '',
      outputs: { ...outputs },
    });
    if (!ok) return `when='${node.when}' evaluated false`;
  }
  return null;
}

export function buildWorkflowNodeContext(
  node: DagNode,
  opts: RunWorkflowOpts,
  artifactsDir: string,
  outputs: Readonly<Record<string, NodeOutput>>,
): NodeExecContext {
  const toolPolicy: ToolPolicy = {
    ...(node.allowed_tools ? { allow: node.allowed_tools } : {}),
    ...(node.denied_tools ? { deny: node.denied_tools } : {}),
  };
  return {
    arguments: opts.arguments,
    artifactsDir,
    outputs: { ...outputs },
    resolvedProvider: node.provider ?? opts.workflow.provider,
    resolvedModel: node.model ?? opts.workflow.model,
    toolPolicy,
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.screen !== undefined ? { screen: opts.screen } : {}),
    ...(opts.onTokenChunk !== undefined
      ? { onTokenChunk: (chunk: string) => opts.onTokenChunk!(node.id, chunk) }
      : {}),
  };
}

export function subworkflowChildRunId(node: DagNode, opts: RunWorkflowOpts): string | undefined {
  try {
    return isSubworkflowNode(node) && !(!opts.ignorePins && readWorkflowPin(opts.workflow.name, node.id) !== null)
      ? generateRunId()
      : undefined;
  } catch {
    return undefined;
  }
}

export function evaluateWorkflowNodeSkip(
  node: DagNode,
  opts: RunWorkflowOpts,
  outputs: Readonly<Record<string, NodeOutput>>,
): string | null {
  const sources = opts.onlyNode ? [] : opts.workflow.nodes.filter((n) => n.on_error === node.id).map((n) => n.id);
  const failedSources = sources.filter((source) => outputs[source] && !outputs[source]!.ok);
  if (sources.length !== 0 && failedSources.length === 0) return 'on_error source did not fail';
  if (opts.dryRun && isTriggerVariant(node) && !(isManualTriggerNode(node) && node.manualTrigger.fields)) return 'dry-run';
  if (opts.onlyNode) return null;
  return shouldSkipWorkflowNode(node, outputs, failedSources);
}

/** Execute one workflow node (pins, test-mode guard, requires gate, judgment contract, subworkflow, core dispatch). */
export async function executeWorkflowNodeBody(
  node: DagNode,
  ctx: NodeExecContext,
  opts: RunWorkflowOpts,
  deps: WorkflowDeps,
  childRunId?: string,
): Promise<{ readonly result: NodeOutput; readonly blockedReason?: string }> {
  const startedAt = Date.now();
  try {
    const hasPin = !opts.ignorePins && readWorkflowPin(opts.workflow.name, node.id) !== null;
    if (opts.mode === 'test' && (isExternalSideEffectNode(node) || Boolean(node.judgment)) && !hasPin) {
      return { result: { ok: false, output: '', error: 'pin required', durationMs: 0 } };
    }
    if (node.requires && !hasPin) {
      const reason = checkModelRequires(ctx.resolvedProvider, ctx.resolvedModel, node.requires);
      if (reason) {
        return {
          result: { ok: false, output: '', error: `requires unmet — ${reason}`, durationMs: Date.now() - startedAt },
          blockedReason: reason,
        };
      }
    }
    if (node.judgment && !hasPin) {
      const reason = validateJudgmentContract(node)
        ?? (node.observes?.includes('screen') && ctx.screen === undefined
          ? 'screen observation is not wired in this run'
          : null)
        ?? (!deps.runJudgment ? 'deps.runJudgment is not wired in this runtime' : null);
      if (reason) {
        return {
          result: { ok: false, output: '', error: `judgment contract unmet — ${reason}`, durationMs: Date.now() - startedAt },
          blockedReason: reason,
        };
      }
    }
    const result = await normalizeNodeException(() =>
      isSubworkflowNode(node) && childRunId
        ? executeSubworkflowNode(node, ctx, deps, opts, childRunId)
        : node.judgment && !hasPin
          ? executeJudgmentNode(node, ctx, deps, opts.workflow.name, opts.judgmentContext)
          : dispatchNode(node, ctx, deps, opts.workflow.name, opts.ignorePins),
    );
    return { result };
  } catch (err) {
    return {
      result: {
        ok: false,
        output: '',
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      },
    };
  }
}

/** WF2G native seam: evaluate skip rules and execute one node step. */
export async function runWorkflowNodeStep(
  node: DagNode,
  opts: RunWorkflowOpts,
  deps: WorkflowDeps,
  outputs: Readonly<Record<string, NodeOutput>>,
  artifactsDir: string,
  childRunId?: string,
): Promise<WorkflowNodeStep> {
  const skipReason = evaluateWorkflowNodeSkip(node, opts, outputs);
  if (skipReason) return { skipped: skipReason };
  const ctx = buildWorkflowNodeContext(node, opts, artifactsDir, outputs);
  return executeWorkflowNodeBody(node, ctx, opts, deps, childRunId ?? subworkflowChildRunId(node, opts));
}

async function executeJudgmentNode(
  node: DagNode,
  ctx: NodeExecContext,
  deps: WorkflowDeps,
  workflowName: string,
  suppliedObservations?: RunWorkflowOpts['judgmentContext'],
): Promise<NodeOutput> {
  const startedAt = Date.now();
  if (!deps.runJudgment) {
    return {
      ok: false,
      output: '',
      error: 'judgment node requires `deps.runJudgment` (not wired in this runtime)',
      durationMs: Date.now() - startedAt,
    };
  }

  const observed = new Set(node.observes ?? []);
  const judgmentContext = {
    ...(observed.has('goal') ? { goal: ctx.arguments } : {}),
    ...(observed.has('outcome') ? { outcome: ctx.outputs } : {}),
    ...(observed.has('history') ? { history: suppliedObservations?.history ?? ctx.outputs } : {}),
    ...(observed.has('kind') && suppliedObservations?.kind !== undefined ? { kind: suppliedObservations.kind } : {}),
    ...(observed.has('lifecycle') ? { lifecycle: { workflow: workflowName, nodeId: node.id } } : {}),
    ...(observed.has('screen') ? { screen: ctx.screen } : {}),
  };

  try {
    const result = await deps.runJudgment(node.judgment!, judgmentContext);
    if (result.error) {
      return {
        ok: false,
        output: result.output,
        error: result.error,
        durationMs: Date.now() - startedAt,
      };
    }
    const verdictReason = validateJudgmentVerdict(node, result.verdict);
    if (verdictReason) {
      return {
        ok: false,
        output: result.output,
        error: `judgment contract unmet — ${verdictReason}`,
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      ok: result.ok ?? true,
      output: result.output,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      output: '',
      error: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - startedAt,
    };
  }
}

async function dispatchNode(
  node: DagNode,
  ctx: NodeExecContext,
  deps: WorkflowDeps,
  workflowName: string,
  ignorePins = false,
): Promise<NodeOutput> {
  const pinned = ignorePins ? null : readWorkflowPin(workflowName, node.id);
  if (pinned !== null) {
    const output = pinned.value;
    try {
      signalBus().emit({
        source: 'workflow.pin_used',
        tier: 'info',
        message: `pin used · ${workflowName}.${node.id}`,
        payload: { workflowName, nodeId: node.id, note: pinned.note },
      });
    } catch { /* best-effort */ }
    try {
      userIntentLogger().emit({
        surface: 'tui',
        intent: {
          layer: 'system',
          kind: 'system.workflow.pin_used',
          target: { kind: 'workflow', id: workflowName },
          value: { nodeId: node.id, note: pinned.note },
        },
        context: { active_workflow_run_id: workflowName },
      });
    } catch { /* best-effort */ }
    return { ok: true, output, durationMs: 0 };
  }
  if ('call' in node) return { ok: false, output: '', error: `graph unit calls cannot be executed by the workflow runtime: ${node.call}`, durationMs: 0 };
  if (isPluginKindNode(node)) return executePluginKindNode(node, ctx, deps);
  if (isPromptNode(node)) return executePromptNode(node, ctx, deps);
  if (isBashNode(node)) return executeBashNode(node, ctx, deps);
  if (isSkillNode(node)) return executeSkillNode(node, ctx, deps);
  if (isCftNode(node)) return executeCftNode(node, ctx, deps);
  if (isApprovalNode(node)) return executeApprovalNode(node, ctx, deps);
  if (isIfNode(node)) return executeIfNode(node, ctx, deps);
  if (isSwitchNode(node)) return executeSwitchNode(node, ctx, deps);
  if (isIterationNode(node)) return executeIterationNode(node, ctx, deps);
  if (isClassifyNode(node)) return executeClassifyNode(node, ctx, deps);
  if (isExtractNode(node)) return executeExtractNode(node, ctx, deps);
  if (isSetNode(node)) return executeSetNode(node, ctx, deps);
  if (isFilterNode(node)) return executeFilterNode(node, ctx, deps);
  if (isKnowledgeNode(node)) return executeKnowledgeNode(node, ctx, deps);
  if (isTemplateNode(node)) return executeTemplateNode(node, ctx, deps);
  if (isHttpRequestNode(node)) return executeHttpRequestNode(node, ctx, deps);
  if (isShowroomNode(node)) return executeShowroomTemplate(node, ctx, deps);
  if (isTaskNode(node)) return executeTaskNode(node, ctx, deps);
  if (isScheduleTriggerNode(node)) return executeScheduleTriggerNode(node, ctx, deps);
  if (isWebhookTriggerNode(node)) return executeWebhookTriggerNode(node, ctx, deps);
  if (isDiscordTriggerNode(node)) return executeDiscordTriggerNode(node, ctx, deps);
  if (isTelegramTriggerNode(node)) return executeTelegramTriggerNode(node, ctx, deps);
  if (isManualTriggerNode(node)) return executeManualTriggerNode(node, ctx, deps);
  if (isChatTriggerNode(node)) return executeChatTriggerNode(node, ctx, deps);
  const fallbackId = (node as { id: string }).id;
  return {
    ok: false,
    output: '',
    error: `unknown node variant for id '${fallbackId}'`,
    durationMs: 0,
  };
}

export function isExternalSideEffectNode(node: DagNode): boolean {
  return isPluginKindNode(node) || isSubworkflowNode(node) || isBashNode(node) || isSkillNode(node)
    || isCftNode(node) || isApprovalNode(node) || isTaskNode(node)
    || isHttpRequestNode(node) || isIterationNode(node);
}

export function isTriggerVariant(node: DagNode): boolean {
  return (
    isScheduleTriggerNode(node)
    || isWebhookTriggerNode(node)
    || isDiscordTriggerNode(node)
    || isTelegramTriggerNode(node)
    || isManualTriggerNode(node)
    || isChatTriggerNode(node)
  );
}

export function variantOf(node: DagNode): string {
  if (isPluginKindNode(node)) return node.kind;
  if (isKnowledgeNode(node)) return 'knowledge';
  const guards: ReadonlyArray<(node: DagNode) => boolean> = [
    isPromptNode, isBashNode, isSkillNode, isCftNode, isApprovalNode, isIfNode,
    isSwitchNode, isIterationNode, isClassifyNode, isExtractNode, isSetNode,
    isFilterNode, isTemplateNode, isHttpRequestNode, isShowroomNode, isTaskNode,
    isScheduleTriggerNode, isWebhookTriggerNode, isDiscordTriggerNode,
    isTelegramTriggerNode, isManualTriggerNode, isChatTriggerNode, isSubworkflowNode,
  ];
  const index = guards.findIndex((guard) => guard(node));
  const notFound = -1;
  return index === notFound ? 'unknown' : WORKFLOW_CORE_KINDS[index]!;
}

export function generateRunId(): string {
  const ts = Date.now();
  const rnd = Math.random().toString(36).slice(2, 8);
  return `wf-${ts}-${rnd}`;
}

export function defaultRunDir(runId: string): string {
  const envRoot = process.env.ELANOUS_WORKFLOWS_RUNS_DIR?.trim();
  if (envRoot) return join(envRoot, runId);
  return join(elanousStateRoot(), 'workflows-runs', runId);
}

export function resolveRunDir(opts: RunWorkflowOpts, runId: string): string | null {
  if (opts.runDir) return opts.runDir;
  if (opts.artifactsDir) return null;
  return defaultRunDir(runId);
}

export function ensureDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true });
  } catch { /* best-effort */ }
}

export function persistRunHeader(runDir: string, header: RunHeader): void {
  try {
    writeFileSync(join(runDir, 'run.json'), JSON.stringify({ ...header, status: 'running' }, null, 2), 'utf8');
  } catch { /* best-effort */ }
}

export function persistNodeOutput(runDir: string, nodeId: string, result: NodeOutput): void {
  try {
    const safeId = nodeId.replace(/[^A-Za-z0-9._-]/gu, '_');
    writeFileSync(join(runDir, 'nodes', `${safeId}.json`), JSON.stringify(result, null, 2), 'utf8');
  } catch { /* best-effort */ }
}

export function persistRunFinal(runDir: string, final: RunFinal): void {
  try {
    writeFileSync(
      join(runDir, 'run.json'),
      JSON.stringify({ ...final, status: final.ok ? 'done' : 'failed' }, null, 2),
      'utf8',
    );
  } catch { /* best-effort */ }
}
