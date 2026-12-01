/**
 * PLUGIN-WF-MISSIONS-TO-IR (0.4.3 P2 · RFC-ONE-RUNTIME §4c) —
 * Lowers plugin workflows (`SkillWorkflow`) and plugin missions (`MissionDefinition`)
 * into canonical graph IR templates executed through `runGraph` (`src/graph-runner/runner.ts`),
 * retiring both legacy standalone execution paths.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { runGraph, type GraphRunState } from '../../graph-runner/runner.js';
import { runMissionEvaluator } from '../../plugin-missions/evaluator-runner.js';
import type {
  MissionDefinition,
  MissionResult,
  MissionState,
} from '../../plugin-missions/types.js';
import {
  WORKFLOW_DEFAULTS,
  type SkillWorkflow,
  type SkillWorkflowStep,
  type WorkflowRunState,
  type WorkflowStepKind,
  type WorkflowStepOnError,
  type WorkflowStepRunState,
} from '../../plugin-workflows/types.js';

export interface PluginWorkflowStepRunCtx {
  readonly workflowId: string;
  readonly runId: string;
  readonly stepIndex: number;
  readonly abortSignal: AbortSignal;
}

export type PluginWorkflowStepDispatcher = (
  step: SkillWorkflowStep,
  args: Record<string, unknown>,
  runCtx: PluginWorkflowStepRunCtx,
) => Promise<unknown>;

export interface RunPluginWorkflowViaGraphOpts {
  readonly workflowsRoot: string;
  readonly pluginId: string;
  readonly dispatchers: Record<WorkflowStepKind, PluginWorkflowStepDispatcher>;
  readonly onStepComplete?: (state: WorkflowRunState) => void | Promise<void>;
  readonly onAskUser?: (stepId: string, args: Record<string, unknown>) => Promise<WorkflowStepOnError>;
  readonly onEvent?: (event: { type: 'run-start' | 'step-complete' | 'run-end'; state: WorkflowRunState }) => void;
  readonly args?: Record<string, unknown>;
  readonly runId?: string;
  readonly abortSignal?: AbortSignal;
  readonly graphRunsRoot?: string;
}

export interface RunPluginWorkflowViaGraphResult {
  readonly state: WorkflowRunState;
  readonly graphRun: GraphRunState;
}

export interface RunPluginMissionTickViaGraphInput {
  readonly def: MissionDefinition;
  readonly pluginDir: string;
  readonly state: MissionState;
  readonly now?: number;
  readonly onStderr?: (line: string) => void;
  readonly evaluator?: (def: MissionDefinition, input: Parameters<typeof runMissionEvaluator>[1]) => Promise<MissionResult>;
  readonly graphRunsRoot?: string;
}

export interface RunPluginMissionTickViaGraphResult {
  readonly state: MissionState;
  readonly result: MissionResult;
  readonly graphRun: GraphRunState;
}

function safeGraphSegment(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'unit';
}

function coerceOutput(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); }
  catch { return String(value); }
}

/** Lower a `SkillWorkflow` manifest definition into a canonical v1 Graph Template YAML unit. */
export function lowerPluginWorkflowToGraphYaml(def: SkillWorkflow): string {
  const graphId = `plugin-wf.${safeGraphSegment(def.id)}`;
  const singleVisit = 1; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (each workflow step executes once per graph run)
  if (def.steps.length === 0) {
    return [
      `graph_id: ${graphId}`,
      'version: 1',
      'entry_node: done',
      'terminal_nodes: [done, failed]',
      'nodes:',
      `  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      `  - { node_id: failed, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
      'edges: []',
      '',
    ].join('\n');
  }
  const nodes: string[] = [];
  const edges: string[] = [];
  for (let i = 0; i < def.steps.length; i += 1) {
    const nodeId = `step-${i}`;
    const nextNode = i + 1 < def.steps.length ? `step-${i + 1}` : 'done';
    nodes.push(`  - { node_id: ${nodeId}, kind: gate, recipe: 'handler:wf-step-${i}', max_visits: ${singleVisit} }`);
    edges.push(`  - { from: ${nodeId}, on: outcome, map: { ok: ${nextNode}, skip: ${nextNode}, abort: failed, aborted: failed } }`);
  }
  nodes.push(`  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`);
  nodes.push(`  - { node_id: failed, kind: gate, recipe: none, max_visits: ${singleVisit} }`);
  return [
    `graph_id: ${graphId}`,
    'version: 1',
    'entry_node: step-0',
    'terminal_nodes: [done, failed]',
    'nodes:',
    ...nodes,
    'edges:',
    ...edges,
    '',
  ].join('\n');
}

/** Lower a `MissionDefinition` manifest entry into a canonical v1 Graph Template YAML unit. */
export function lowerPluginMissionToGraphYaml(def: MissionDefinition): string {
  const graphId = `plugin-mission.${safeGraphSegment(def.id)}`;
  const singleVisit = 1; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (one evaluation per mission tick)
  return [
    `graph_id: ${graphId}`,
    'version: 1',
    'entry_node: evaluate',
    'terminal_nodes: [done, failed]',
    'nodes:',
    `  - { node_id: evaluate, kind: gate, recipe: 'handler:mission-eval', max_visits: ${singleVisit} }`,
    `  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
    `  - { node_id: failed, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
    'edges:',
    '  - { from: evaluate, on: outcome, map: { done: done, aborted: failed, error: failed, running: done } }',
    '',
  ].join('\n');
}

async function runWorkflowStepWithPolicy(
  step: SkillWorkflowStep,
  args: Record<string, unknown>,
  runCtx: PluginWorkflowStepRunCtx,
  stepState: WorkflowStepRunState,
  opts: RunPluginWorkflowViaGraphOpts,
): Promise<{ status: 'done' | 'skip' | 'abort'; outputText?: string; error?: string }> {
  const dispatch = async () => {
    const fn = opts.dispatchers[step.kind];
    if (!fn) throw new Error(`no dispatcher registered for step kind '${step.kind}'`);
    return fn(step, args, runCtx);
  };
  const onError = step.onError ?? WORKFLOW_DEFAULTS.onError;
  const maxRetries = step.maxRetries ?? WORKFLOW_DEFAULTS.maxRetries;
  stepState.status = 'running';
  stepState.startedAt = Date.now();

  let attempt = 0;
  let lastError: string | undefined;
  while (attempt <= (onError === 'retry' ? maxRetries : 0)) {
    attempt += 1;
    try {
      const result = await dispatch();
      if (onError === 'retry' && attempt > 1) stepState.retries = attempt - 1;
      return { status: 'done', outputText: coerceOutput(result) };
    } catch (err) {
      lastError = (err as Error).message ?? String(err);
      stepState.error = lastError;
      if (onError === 'retry' && attempt <= maxRetries) continue;
      break;
    }
  }
  if (onError === 'retry') stepState.retries = Math.max(0, attempt - 1);
  if (onError === 'skip') return { status: 'skip' };
  if (onError === 'ask') {
    const decision = await (opts.onAskUser?.(step.id, args) ?? Promise.resolve('abort' as WorkflowStepOnError));
    if (decision === 'skip') return { status: 'skip' };
    if (decision === 'retry') {
      try {
        const result = await dispatch();
        return { status: 'done', outputText: coerceOutput(result) };
      } catch (err) {
        lastError = (err as Error).message ?? String(err);
        stepState.error = lastError;
      }
    }
  }
  stepState.status = 'error';
  return { status: 'abort', ...(lastError !== undefined ? { error: lastError } : {}) };
}

/** Execute a `SkillWorkflow` by lowering it to IR and running it through `runGraph`. */
export async function runPluginWorkflowViaGraph(
  def: SkillWorkflow,
  opts: RunPluginWorkflowViaGraphOpts,
): Promise<RunPluginWorkflowViaGraphResult> {
  const runId = opts.runId ?? randomUUID().slice(0, 8);
  const now = Date.now();
  const state: WorkflowRunState = {
    workflowId: def.id,
    runId,
    pluginId: opts.pluginId,
    status: 'running',
    currentStep: 0,
    steps: def.steps.map((s, idx) => ({
      index: idx,
      kind: s.kind,
      stepId: s.id,
      status: 'pending',
    })),
    startedAt: now,
  };
  const abortCtl = new AbortController();
  if (opts.abortSignal) {
    if (opts.abortSignal.aborted) abortCtl.abort();
    else opts.abortSignal.addEventListener('abort', () => abortCtl.abort(), { once: true });
  }
  opts.onEvent?.({ type: 'run-start', state: structuredClone(state) });

  const runDir = join(opts.workflowsRoot, '.elanous', 'workflows', `${def.id}-${runId}`);
  if (!existsSync(runDir)) mkdirSync(runDir, { recursive: true });
  const accumulatedArgs: Record<string, unknown> = { ...(opts.args ?? {}) };

  const handlers: Record<string, InProcessHandler> = {};
  for (let i = 0; i < def.steps.length; i += 1) {
    const step = def.steps[i]!;
    handlers[`wf-step-${i}`] = async () => {
      if (abortCtl.signal.aborted) {
        state.status = 'aborted';
        return { ok: true, outcome: 'aborted', result: { aborted: true } };
      }
      state.currentStep = i;
      const stepState = state.steps[i]!;
      const stepArgs = { ...accumulatedArgs, ...(step.args ?? {}) };
      const outcome = await runWorkflowStepWithPolicy(step, stepArgs, {
        workflowId: def.id,
        runId,
        stepIndex: i,
        abortSignal: abortCtl.signal,
      }, stepState, opts);
      stepState.endedAt = Date.now();
      if (outcome.status === 'abort') {
        state.status = 'error';
        state.error = outcome.error ?? 'step aborted';
        return { ok: true, outcome: 'abort', result: { error: state.error } };
      }
      if (outcome.status === 'skip') {
        stepState.status = 'skipped';
        await opts.onStepComplete?.(state);
        opts.onEvent?.({ type: 'step-complete', state: structuredClone(state) });
        return { ok: true, outcome: 'skip', result: { skipped: true } };
      }
      stepState.status = 'done';
      stepState.output = outcome.outputText ?? '';
      if (outcome.outputText !== undefined) {
        const filename = step.handoff?.outputPath ?? `step-${i + 1}.md`;
        const outPath = join(runDir, filename);
        try { writeFileSync(outPath, outcome.outputText, 'utf8'); } catch { /* best-effort handoff artifact */ }
        stepState.outputPath = outPath;
        if (step.handoff?.passToNext) {
          for (const k of step.handoff.passToNext) accumulatedArgs[k] = outcome.outputText;
        }
      }
      await opts.onStepComplete?.(state);
      opts.onEvent?.({ type: 'step-complete', state: structuredClone(state) });
      return { ok: true, outcome: 'ok', result: { stepId: step.id, output: stepState.output } };
    };
  }

  const graphDir = mkdtempSync(join(tmpdir(), 'plugin-wf-ir-'));
  try {
    const graphPath = join(graphDir, 'workflow.yaml');
    writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n', 'utf8');
    writeFileSync(graphPath, lowerPluginWorkflowToGraphYaml(def), 'utf8');
    const graphRun = await runGraph(graphPath, {
      deps: {
        root: opts.graphRunsRoot ?? join(graphDir, 'runs'),
        inProcessHandlers: handlers,
      },
      quiet: true,
    });
    state.endedAt = Date.now();
    if (state.status === 'running') state.status = 'done';
    await opts.onStepComplete?.(state);
    opts.onEvent?.({ type: 'run-end', state: structuredClone(state) });
    return { state: structuredClone(state), graphRun };
  } finally {
    rmSync(graphDir, { recursive: true, force: true });
  }
}

function safeRead(filePath: string): string {
  try {
    if (!existsSync(filePath)) return '';
    return readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

function lastNonErrorResult(state: MissionState): MissionResult | undefined {
  for (let i = state.history.length - 1; i >= 0; i -= 1) {
    const r = state.history[i]!.result;
    if (!r.error) return r;
  }
  return undefined;
}

function countTrailingErrors(state: MissionState): number {
  let n = 0;
  for (let i = state.history.length - 1; i >= 0; i -= 1) {
    if (state.history[i]!.result.error) n += 1;
    else break;
  }
  return n;
}

/** Execute one `MissionDefinition` evaluation tick by lowering to IR and running through `runGraph`. */
export async function runPluginMissionTickViaGraph(
  input: RunPluginMissionTickViaGraphInput,
): Promise<RunPluginMissionTickViaGraphResult> {
  const nextState: MissionState = structuredClone(input.state);
  let evalResult: MissionResult = { done: false };
  const now = input.now ?? Date.now();

  const graphDir = mkdtempSync(join(tmpdir(), 'plugin-mission-ir-'));
  try {
    const graphPath = join(graphDir, 'mission.yaml');
    writeFileSync(join(graphDir, 'recipes.yaml'), '{}\n', 'utf8');
    writeFileSync(graphPath, lowerPluginMissionToGraphYaml(input.def), 'utf8');

    const graphRun = await runGraph(graphPath, {
      deps: {
        root: input.graphRunsRoot ?? join(graphDir, 'runs'),
        inProcessHandlers: {
          'mission-eval': async () => {
            const goalContent = safeRead(join(input.pluginDir, input.def.goalPath));
            const sandboxContent = safeRead(join(input.pluginDir, input.def.sandboxPath));
            const evalInput = {
              missionId: input.def.id,
              iteration: nextState.iteration + 1,
              ...(nextState.lastResult ? { lastResult: nextState.lastResult } : {}),
              workDir: input.pluginDir,
              goalContent,
              sandboxContent,
            };
            evalResult = input.evaluator
              ? await input.evaluator(input.def, evalInput)
              : await runMissionEvaluator(input.def, evalInput, {
                ...(input.onStderr ? { onStderr: input.onStderr } : {}),
              });

            nextState.lastResult = evalResult;
            const nextIteration = nextState.iteration + 1;
            const policy = input.def.keepPolicy;
            const prev = lastNonErrorResult(nextState);
            let kept = false;
            if (evalResult.error) kept = false;
            else if (policy === 'pass_only') kept = evalResult.done;
            else if (policy === 'score_improvement') {
              if (typeof evalResult.score !== 'number') kept = false;
              else if (prev?.score === undefined) kept = true;
              else kept = evalResult.score > prev.score;
            } else {
              kept = true;
            }
            nextState.history.push({ iteration: nextIteration, result: evalResult, ts: now });
            if (kept || policy === 'never') nextState.iteration = nextIteration;

            if (evalResult.done) {
              nextState.status = 'done';
              nextState.endedAt = now;
              return { ok: true, outcome: 'done', result: evalResult };
            }
            if (nextState.iteration >= input.def.maxIterations) {
              nextState.status = 'aborted';
              nextState.endedAt = now;
              return { ok: true, outcome: 'aborted', result: evalResult };
            }
            if (evalResult.error && policy === 'pass_only' && countTrailingErrors(nextState) >= 3) { // 출처: src/plugin-missions/registry.ts (3 consecutive errors halt pass_only mission)
              nextState.status = 'error';
              nextState.endedAt = now;
              return { ok: true, outcome: 'error', result: evalResult };
            }
            return { ok: true, outcome: 'running', result: evalResult };
          },
        },
      },
      quiet: true,
    });
    return { state: nextState, result: evalResult, graphRun };
  } finally {
    rmSync(graphDir, { recursive: true, force: true });
  }
}
