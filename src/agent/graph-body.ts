// SUBAGENT-GRAPH-BODY (0.4.5 P0 · 대표 12-04 00:23 «서브에이전트 안에서도 작업을 할 때 그래프를 이용해서 진행할 수 있지 않나요?»)
// S: an eln subagent runs one tool loop with a hidden «continue inside» loop around it (runner.ts runEncapsulated) — the
//    choices it makes (keep going · stop · is it done) live in code and leave no run ledger.
// C: the graph runner has LLM · decision · verify nodes and a run ledger, but a subagent never used them.
// A: a STRUCTURED task (numbered steps ≥ min_step_lines, or declared outputs — graphs/policies/subagent-graph-body.yaml)
//    runs as the body graph graphs/subagent/subagent-body.yaml through runGraph: `work` = the subagent's own LLM
//    (the loop suspends at each tool batch, which the `tools` code handler dispatches) · `route` = a rule decision node (continue · verify · finish · stop) · `verify` = the declared
//    outputs are in the answer (rework up to max_reworks). A plain question keeps the tool loop.
// 세 얼굴: 관측 = the graph run (`eln graph runs` · graph-run event ledger) ⊕ debug agent.body picked / graph-run / fallback ·
//          판단 근거 = the policy YAML + the decision node's rules in the graph YAML ·
//          수복과 인계 = a missing template falls back to the tool loop; a graph that stops or fails
//          returns the last answer under «[subagent incomplete · reason: …]».
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { StreamWithToolsHandlers } from '../llm.js';
import type { InProcessHandler, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';
import { argAuthorizes } from '../graph-runner/arg-authority.js';
import { argAdjustmentPolicy } from '../graph-runner/arg-node-adjustment.js';
import type { GraphSubscriptionDispatch } from '../graph-runner/graph-subscriptions.js';
import type { GraphEdgeSpec, GraphNodeSpec } from '../self-implement/graph-yaml.js';
import { oldFormText } from '../graph-v2/graph-document.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SUBAGENT_GRAPH_BODY_POLICY_PATH = join(REPO, 'graphs', 'policies', 'subagent-graph-body.yaml');

export interface SubagentGraphBodyPolicy {
  readonly enabled: boolean;
  /** Absolute path of the body graph. */
  readonly template: string;
  readonly minStepLines: number;
  readonly outputMarkers: readonly string[];
  /** The output markers whose text is a completion condition: a sentence under one is not an output to repeat. */
  readonly conditionMarkers: readonly string[];
  readonly maxReworks: number;
  /** Absolute path of the graph a subagent with a checked delivery walks. */
  readonly codeTemplate: string;
  readonly editTools: readonly string[];
  readonly idleMs: number;
  readonly toolMs: number;
  readonly stopGraceMs: number;
}

/** SUBAGENT-CODE-BODY-ARG: the host's own delivery check, and the one count of asks its outer loop and the graph share. */
export interface SubagentDelivery {
  /** False once the host stopped checking (a later turn repairs a refused push, not the delivery). */
  open(): boolean;
  /** What the delivery still lacks, or null when it is complete. */
  gap(text: string): string | null | Promise<string | null>;
  /** Take one ask from the shared count; false = spent. */
  take(): boolean;
  /** The request to finish, worded by the host. */
  ask(gap: string): string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v: unknown, zeroOk = false): number | null =>
  typeof v === 'number' && Number.isInteger(v) && (zeroOk ? v >= 0 : v > 0) ? v : null;

export function parseSubagentGraphBodyPolicy(text: string, repo = REPO): { policy: SubagentGraphBodyPolicy | null; errors: string[] } {
  let raw: unknown;
  try { raw = parseYaml(text); } catch (e) { return { policy: null, errors: [`policy YAML: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(raw)) return { policy: null, errors: ['policy: a mapping is required'] };
  const errors: string[] = [];
  if (typeof raw.enabled !== 'boolean') errors.push('enabled: true | false is required');
  const template = typeof raw.template === 'string' && raw.template.trim() ? join(repo, raw.template.trim()) : null;
  if (!template) errors.push('template: a repo-relative graph path is required');
  const minStepLines = posInt(raw.min_step_lines); if (minStepLines === null) errors.push('min_step_lines: a positive integer is required');
  const markers = Array.isArray(raw.output_markers) && raw.output_markers.every((m) => typeof m === 'string' && m.trim())
    ? (raw.output_markers as string[]).map((m) => m.trim().toLowerCase()) : null;
  if (!markers) errors.push('output_markers: a list of line markers is required');
  const conditions = Array.isArray(raw.condition_markers) && raw.condition_markers.every((m) => typeof m === 'string' && m.trim())
    ? (raw.condition_markers as string[]).map((m) => m.trim().toLowerCase()) : null;
  if (!conditions) errors.push('condition_markers: a list of line markers is required');
  const maxReworks = posInt(raw.max_reworks, true); if (maxReworks === null) errors.push('max_reworks: an integer ≥ 0 is required');
  const codeTemplate = typeof raw.code_template === 'string' && raw.code_template.trim() ? join(repo, raw.code_template.trim()) : null;
  if (!codeTemplate) errors.push('code_template: a repo-relative graph path is required');
  const editTools = Array.isArray(raw.edit_tools) && raw.edit_tools.length && raw.edit_tools.every((t) => typeof t === 'string' && t.trim()) ? raw.edit_tools as string[] : null;
  if (!editTools) errors.push('edit_tools: a list of tool names is required');
  const idleMs = posInt(raw.idle_ms); if (idleMs === null) errors.push('idle_ms: a positive integer is required');
  const toolMs = posInt(raw.tool_ms); if (toolMs === null) errors.push('tool_ms: a positive integer is required');
  const stopGraceMs = posInt(raw.stop_grace_ms); if (stopGraceMs === null) errors.push('stop_grace_ms: a positive integer is required');
  if (errors.length) return { policy: null, errors };
  return { policy: { codeTemplate: codeTemplate!, editTools: editTools!, idleMs: idleMs!, toolMs: toolMs!, stopGraceMs: stopGraceMs!, enabled: raw.enabled as boolean, template: template!, minStepLines: minStepLines!, outputMarkers: markers!, conditionMarkers: conditions!, maxReworks: maxReworks! }, errors };
}

export function loadSubagentGraphBodyPolicy(path = SUBAGENT_GRAPH_BODY_POLICY_PATH): { policy: SubagentGraphBodyPolicy | null; errors: string[] } {
  if (!existsSync(path)) return { policy: null, errors: [`${path}: missing`] };
  return parseSubagentGraphBodyPolicy(readFileSync(path, 'utf8'));
}

const STEP_LINE = /^\s*(?:\d{1,2}[.)]|[-*]\s*\[[ xX]\])\s+\S/u;

/** Numbered («1.» «2)») and checklist («- [ ]») lines — the task's declared steps. */
export function countStepLines(prompt: string): number {
  return prompt.split('\n').filter((line) => STEP_LINE.test(line)).length;
}

/** Outputs the task declares: the items after an output marker line (inline «Outputs: a, b» or the «- item» lines below it).
 *  Under a condition marker («Done when: a finished goal reports …») only a one-word name is an output: no answer repeats a
 *  sentence word for word, so checking one failed finished work (SUBAGENT-DONE-WHEN-CONDITION). */
export function declaredOutputs(prompt: string, markers: readonly string[], conditions: readonly string[] = []): string[] {
  const out: string[] = [];
  const lines = prompt.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const marker = markers.find((m) => line.toLowerCase().startsWith(m));
    if (!marker) continue;
    const named = (text: string) => !conditions.includes(marker) || !/\s/u.test(text);
    const inline = line.slice(marker.length).trim();
    if (inline && named(inline.replace(/[,·]\s+/gu, ','))) out.push(...inline.split(/[,·]/u).map((s) => s.trim()).filter(Boolean));
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s*[-*]\s+(.+)$/u.exec(lines[j]!);
      if (!item) break;
      if (named(item[1]!.trim())) out.push(item[1]!.trim());
    }
  }
  return [...new Set(out.map((o) => o.replace(/^`|`$/gu, '')))];
}

export interface SubagentBodyPick {
  readonly body: 'graph' | 'loop';
  readonly reason: string;
  readonly steps: number;
  readonly outputs: readonly string[];
}

/** The YAML rule: graph when the task has ≥ min_step_lines steps or declares outputs; else the plain tool loop. */
export function chooseSubagentBody(prompt: string, policy: SubagentGraphBodyPolicy | null, delivery = false): SubagentBodyPick {
  if (!policy) return { body: 'loop', reason: 'policy unreadable', steps: 0, outputs: [] };
  const steps = countStepLines(prompt);
  const outputs = declaredOutputs(prompt, policy.outputMarkers, policy.conditionMarkers);
  if (!policy.enabled) return { body: 'loop', reason: 'disabled in policy', steps, outputs };
  if (delivery) return { body: 'graph', reason: 'the host checks a delivery', steps, outputs };
  if (steps >= policy.minStepLines) return { body: 'graph', reason: `${steps} step lines ≥ ${policy.minStepLines}`, steps, outputs };
  if (outputs.length) return { body: 'graph', reason: `declared outputs: ${outputs.join(', ')}`, steps, outputs };
  return { body: 'loop', reason: `plain task (${steps} step lines · no declared outputs)`, steps, outputs };
}

const MISSING_EVENT = 'subagent.delivery.missing';

export type SubagentExit = 'done' | 'abnormal' | 'incomplete' | 'preface' | 'same-reply' | 'cap-spent';

export interface SubagentGraphBodyDeps {
  readonly taskId: string;
  readonly agent: string;
  readonly parentTaskId?: string;
  readonly parentSessionId?: string;
  /** Runs the existing tool loop and exposes its tool batch boundary to the graph. */
  runOnce(toolBatch?: StreamWithToolsHandlers['toolBatch'], signal?: AbortSignal): Promise<string>;
  /** Present when the host checks a delivery: the body walks policy.codeTemplate. */
  readonly delivery?: SubagentDelivery;
  /** Has the model called an edit tool yet? */
  edited?(): boolean;
  /** Append a user turn before the next step. */
  pushUser(text: string): void;
  /** Tool calls so far (a step with none that only announces is a preface). */
  toolCount(): number;
  /** Words, tool calls and tool results so far (absent = tool calls only), and whether a started tool has not answered yet. */
  activity?(): { readonly moves: number; readonly running: boolean };
  /** done · abnormal · incomplete · preface for one answer (toolsDelta = tool calls in that step). */
  classify(text: string, toolsDelta: number): Exclude<SubagentExit, 'same-reply' | 'cap-spent'>;
  readonly continuePrompt: string;
  readonly prefacePrompt: string;
  readonly continueCap: number;
  incompleteLine(reason: string, attempts: number): string;
  /** Graph run state root (tests · sims); omitted = the universe's state root, so the run shows in `eln graph runs`. */
  readonly root?: string;
  readonly signal?: AbortSignal;
  /** Injection seam for tests; default = graph-runner runGraph. */
  runGraph?: typeof import('../graph-runner/runner.js').runGraph;
}

/** Thrown only when the graph could not start — nothing ran, so the caller may run the tool loop instead. */
/** null once the signal fires. */
const passed = (signal: AbortSignal) => new Promise<null>(resolve => {
  if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true });
});
/** The body returned while its step may still write: nobody else may work in that folder or session. */
export class SubagentStepStillRunning extends Error {}
export class SubagentGraphBodyNotStarted extends Error {}

export interface SubagentGraphBodyResult {
  readonly text: string;
  readonly status: string;
  readonly terminal: string | undefined;
  readonly path: readonly string[];
  readonly runId: string | undefined;
}

export async function runSubagentGraphBody(prompt: string, pick: SubagentBodyPick, policy: SubagentGraphBodyPolicy,
  deps: SubagentGraphBodyDeps): Promise<SubagentGraphBodyResult> {
  const delivery = deps.delivery;
  const template = delivery ? policy.codeTemplate : policy.template;
  if (!deps.runGraph && !existsSync(template)) {
    throw new SubagentGraphBodyNotStarted(`graph template missing: ${template}`);
  }
  let calls = 0;
  let continues = 0, idle = 0;
  let reworks = 0;
  let lastText = '';
  let lastExit: SubagentExit = 'done';
  let next: { kind: 'continue' | 'preface' | 'rework' | 'make'; missing?: readonly string[] } | undefined;
  let stopWhy = '';
  const seen = new Set<string>();
  const stoppedStep = new AbortController();
  const stepSignal = deps.signal ? AbortSignal.any([deps.signal, stoppedStep.signal]) : stoppedStep.signal;
  let step: Promise<string> | undefined;
  const activity = () => deps.activity?.() ?? { moves: deps.toolCount(), running: false };
  /** Fires when a whole idle_ms passed without a move. A tool that runs is progress (a silent test may take long) up to tool_ms. */
  const quiet = (): AbortSignal => {
    const stop = new AbortController();
    const watch = (before: number, still: number): void => { void passed(AbortSignal.timeout(policy.idleMs)).then(() => {
      const { moves, running } = activity(), spent = moves === before ? still + policy.idleMs : 0;
      if (spent && (!running || spent >= policy.toolMs)) stop.abort(new DOMException(`no progress for ${spent}ms`, 'TimeoutError')); else watch(moves, spent);
    }); };
    watch(activity().moves, 0);
    return stop.signal;
  };
  /** Set for a step the host asked for; the work's own first step has no stop here. */
  let wall: AbortSignal | undefined;
  const late = () => !!wall?.aborted && !stepSignal.aborted;
  let beforeTools = 0;
  let askedToMake = false;
  // Each rendezvous suspends the existing loop until runGraph arrives at the node
  // that owns the next effect. The model can resume once the code node is recorded.
  let waitingForTools = Promise.withResolvers<void>();
  let beginTools = Promise.withResolvers<void>();
  let toolsFinished = Promise.withResolvers<void>();
  let resumeLLM = Promise.withResolvers<void>();
  let suspended: 'before-tools' | 'after-tools' | undefined;
  let making = false;
  const toolBatch = {
    before() {
      stepSignal.throwIfAborted();
      // A checked delivery visits the graph on its phase change only: a visit per tool batch tripled the memory of a small body.
      if (delivery && (making || !deps.edited?.())) return Promise.resolve();
      making = true;
      suspended = 'before-tools';
      waitingForTools.resolve();
      return beginTools.promise;
    },
    after() {
      if (suspended !== 'before-tools') return Promise.resolve();
      suspended = 'after-tools';
      toolsFinished.resolve();
      return resumeLLM.promise;
    },
  };
  const runTools = async (): Promise<InProcessHandlerResult> => {
    if (suspended !== 'before-tools' || !step) throw new Error('No pending tool batch');
    const toolCount = deps.toolCount();
    beginTools.resolve();
    await Promise.race([toolsFinished.promise, step]);
    return { ok: true, outcome: delivery ? 'make' : 'ok', result: { tools: deps.toolCount() - toolCount } };
  };
  const work = async (): Promise<InProcessHandlerResult> => {
    if (!step && calls > 0) {
      if (next?.kind === 'rework') deps.pushUser(`Your answer is missing declared outputs: ${next.missing!.join(', ')}. Produce them now, then give the final answer.`);
      else if (next?.kind === 'make') deps.pushUser(delivery!.ask(gap!));
      else deps.pushUser(next?.kind === 'preface' ? deps.prefacePrompt : deps.continuePrompt);
      if (next?.kind !== 'rework' && next?.kind !== 'make') { continues++; idle++; }
    }
    if (!step) {
      beforeTools = deps.toolCount();
      askedToMake = next?.kind === 'make';
      wall = next?.kind === 'make' ? quiet() : undefined;
      step = deps.runOnce(toolBatch, wall ? AbortSignal.any([stepSignal, wall]) : stepSignal);
    } else if (suspended === 'after-tools') {
      const previousResume = resumeLLM;
      waitingForTools = Promise.withResolvers<void>();
      beginTools = Promise.withResolvers<void>();
      toolsFinished = Promise.withResolvers<void>();
      resumeLLM = Promise.withResolvers<void>();
      suspended = undefined;
      previousResume.resolve();
    }
    // The stop is judged here, not by the step: a tool may ignore the abort, or return a finished answer after it. A stopped step stays
    // in `step`, so the body gives it stop_grace_ms to end before it returns, and its answer is dropped.
    const text = await Promise.race([step, waitingForTools.promise, ...(wall ? [passed(wall)] : [])]).catch(error => { if (!late()) throw error; return null; });
    if (text === null || late()) return { ok: true, outcome: 'late', result: { reason: 'made no progress' } };
    if (text === undefined) return { ok: true, outcome: 'tools', result: {} };
    step = undefined;
    calls++;
    const toolsDelta = deps.toolCount() - beforeTools;
    if (toolsDelta > 0) idle = 0; // it worked: only answers in a row without a tool call use up the cap
    const key = text.trim();
    // After an ask the delivery check judges the work, not the words: the same closing line may follow a new commit.
    lastExit = askedToMake ? 'done' : toolsDelta === 0 && seen.has(key) ? 'same-reply' : deps.classify(text, toolsDelta);
    seen.add(key);
    lastText = text;
    next = lastExit === 'preface' ? { kind: 'preface' } : { kind: 'continue' };
    if (lastExit === 'same-reply') stopWhy = 'same reply twice — no progress';
    else if (deps.continueCap - idle <= 0 && (lastExit === 'incomplete' || lastExit === 'preface')) {
      stopWhy = `continue cap ${deps.continueCap} spent`;
      lastExit = 'cap-spent';
    }
    return { ok: true, outcome: 'ok', result: { exit: lastExit, continues_left: deps.continueCap - idle, steps: calls, chars: text.length } };
  };
  const verify = async (): Promise<InProcessHandlerResult> => {
    if (delivery) {
      gap = await delivery.gap(lastText);
      return { ok: true, outcome: gap ? 'missing' : 'ok', result: { gap: gap?.slice(0, 300) ?? null, repairs } };
    }
    const answer = lastText.toLowerCase();
    const missing = pick.outputs.filter((o) => !answer.includes(o.toLowerCase()));
    if (!missing.length) return { ok: true, outcome: 'ok', result: { declared: pick.outputs.length, missing: 0 } };
    if (reworks < policy.maxReworks) {
      reworks++;
      next = { kind: 'rework', missing };
      return { ok: true, outcome: 'rework', result: { declared: pick.outputs.length, missing: missing.length, reworks } };
    }
    stopWhy = `declared outputs missing after ${reworks} reworks: ${missing.join(', ')}`;
    return { ok: true, outcome: 'incomplete', result: { declared: pick.outputs.length, missing: missing.length, reworks } };
  };
  // ARG (SUBAGENT-CODE-BODY-ARG): observe = the host's gap · decide = the graph's supervisor row, the ARG node ceiling and the
  // shared ask count · act = one appended repair node in the same session, then verify again.
  let gap: string | null = null;
  let repairs = 0;
  const supervise: InProcessHandler = async (ctx) => {
    const row = parseGraphTemplateYaml(oldFormText(readFileSync(template, 'utf8'), template), template).template?.supervisors?.[0];
    // A body that wrote nothing has nothing to repair: the ask is the start of its making, and ARG's one node stays for the repair.
    if (!deps.edited?.()) {
      if (!delivery!.take()) return { ok: true, outcome: 'spent', result: { refusal: 'the shared count of asks is spent', repairs, gap } };
      next = { kind: 'make' }; making = true;
      return { ok: true, outcome: 'make', result: { gap } };
    }
    const refusal = !argAuthorizes(row, 'repair') || !argAuthorizes(row, 'add-node') ? 'the graph grants no repair authority'
      : repairs >= argAdjustmentPolicy().maxAddedNodes ? 'the ARG node ceiling is spent'
      : !delivery!.take() ? 'the shared count of asks is spent' : null;
    if (refusal) return { ok: true, outcome: 'spent', result: { refusal, repairs, gap } };
    repairs++;
    await ctx.emitEvent!(MISSING_EVENT, { repair: repairs });
    return { ok: true, outcome: 'repair', result: { repair: repairs, gap } };
  };
  const repair = async (): Promise<InProcessHandlerResult> => {
    wall = quiet();
    deps.pushUser(delivery!.ask(gap!));
    const text = await deps.runOnce(undefined, AbortSignal.any([stepSignal, wall]))
      .catch(error => { if (!late()) throw error; return null; });
    if (text === null || wall.aborted) return { ok: true, outcome: 'fail', result: { reason: 'repair made no progress' } };
    calls++;
    lastText = text;
    return { ok: true, outcome: 'ok', result: { chars: text.length } };
  };
  const appendRepair = async (dispatch: GraphSubscriptionDispatch): Promise<void> => {
    if (dispatch.event.type !== MISSING_EVENT || !dispatch.appendGraph) return;
    const nodeId = `repair-${repairs}`;
    const done = await dispatch.appendGraph({
      nodes: [{ nodeId, kind: 'agent', recipe: 'handler:subagent-repair', maxVisits: 1 } as GraphNodeSpec],
      edges: [{ from: nodeId, on: 'outcome', map: { ok: 'verify', fail: 'undelivered', error: 'undelivered' } } as GraphEdgeSpec],
      entryNodeId: nodeId, returnTo: 'verify', failureTo: 'undelivered', reason: `the delivery is missing: ${gap}`.slice(0, 300),
    });
    debug.log('agent.body', 'arg-repair', { taskId: deps.taskId, nodeId, disposition: done.disposition, gap: gap?.slice(0, 300) });
  };
  const record = async (): Promise<InProcessHandlerResult> => ({ ok: true, outcome: 'ok', result: { delivered: true, repairs, steps: calls, tools: deps.toolCount() } });
  const run = deps.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
  debug.log('agent.body', 'graph-run', { taskId: deps.taskId, agent: deps.agent, template, reason: pick.reason });
  let state: Awaited<ReturnType<typeof run>>;
  try {
    state = await run(template, { quiet: true, requireEventLedger: true, signal: deps.signal, input: { task: deps.taskId, agent: deps.agent, steps: pick.steps, outputs: pick.outputs.length,
      ...(deps.parentTaskId ? { parentTask: deps.parentTaskId } : {}),
      ...(deps.parentSessionId ? { parentSession: deps.parentSessionId } : {}) },
      deps: { ...(deps.root ? { root: deps.root } : {}), inProcessHandlers: { 'subagent-work': work, 'subagent-tools': runTools, 'subagent-verify': verify,
        ...(delivery ? { 'subagent-supervise': supervise, 'subagent-repair': repair, 'subagent-record': record } : {}) },
        ...(delivery ? { dispatchGraphSubscription: appendRepair } : {}) } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.log('agent.body', 'graph-error', { taskId: deps.taskId, calls, error: message }, { level: 'warn' });
    return { text: `${deps.incompleteLine(`graph body error: ${message.slice(0, 160)}`, continues)}\n${lastText}`, status: 'error', terminal: undefined, path: [], runId: undefined };
  } finally {
    if (step) {
      stoppedStep.abort(new DOMException('Subagent graph body stopped', 'GraphBodyStopped'));
      if (suspended === 'before-tools') beginTools.reject(stoppedStep.signal.reason);
      if (suspended === 'after-tools') resumeLLM.reject(stoppedStep.signal.reason);
      const ended = await Promise.race([step.then(() => true, () => true), passed(AbortSignal.timeout(policy.stopGraceMs))]);
      if (ended === null) throw new SubagentStepStillRunning(`undelivered: a step still runs ${policy.stopGraceMs}ms after it was stopped · do not reuse its folder or session`);
    }
  }
  const stopped = state.path.includes('stopped');
  const terminal = stopped ? 'stopped' : state.path.at(-1);
  debug.log('agent.body', 'graph-done', { taskId: deps.taskId, runId: state.runId, status: state.status, terminal, steps: calls, continues, reworks, repairs, exit: lastExit });
  // An undelivered body keeps its own last words: the host judges the delivery and asks again while its count lasts.
  const text = terminal === 'done' && state.status === 'done' || terminal === 'undelivered' ? lastText
    : `${deps.incompleteLine(stopWhy || `graph body ${state.status}${terminal ? ` at ${terminal}` : ''}`, continues)}\n${lastText}`;
  return { text, status: state.status, terminal, path: state.path, runId: state.runId };
}
