// SUBAGENT-GRAPH-BODY (0.4.5 P0 · 대표 12-04 00:23 «서브에이전트 안에서도 작업을 할 때 그래프를 이용해서 진행할 수 있지 않나요?»)
// S: an eln subagent runs one tool loop with a hidden «continue inside» loop around it (runner.ts runEncapsulated) — the
//    choices it makes (keep going · stop · is it done) live in code and leave no run ledger.
// C: the graph runner has LLM · decision · verify nodes and a run ledger, but a subagent never used them.
// A: a STRUCTURED task (numbered steps ≥ min_step_lines, or declared outputs — graphs/policies/subagent-graph-body.yaml)
//    runs as the body graph graphs/subagent/subagent-body.yaml through runGraph: `work` = the subagent's own LLM + tool calls
//    (one runOnce per visit) · `route` = a rule decision node (continue · verify · finish · stop) · `verify` = the declared
//    outputs are in the answer (rework up to max_reworks). A plain question keeps the tool loop.
// 세 얼굴: 관측 = the graph run (`eln graph runs` · graph-run event ledger) ⊕ debug agent.body picked / graph-run / fallback ·
//          판단 근거 = the policy YAML + the decision node's rules in the graph YAML ·
//          수복과 인계 = a graph that cannot start falls back to the tool loop (nothing ran twice); a graph that stops or fails
//          after work began returns the last answer under «[subagent incomplete · reason: …]».
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { InProcessHandlerContext, InProcessHandlerResult } from '../graph-runner/in-process-registry.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SUBAGENT_GRAPH_BODY_POLICY_PATH = join(REPO, 'graphs', 'policies', 'subagent-graph-body.yaml');

export interface SubagentGraphBodyPolicy {
  readonly enabled: boolean;
  /** Absolute path of the body graph. */
  readonly template: string;
  readonly minStepLines: number;
  readonly outputMarkers: readonly string[];
  readonly maxReworks: number;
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
  const maxReworks = posInt(raw.max_reworks, true); if (maxReworks === null) errors.push('max_reworks: an integer ≥ 0 is required');
  if (errors.length) return { policy: null, errors };
  return { policy: { enabled: raw.enabled as boolean, template: template!, minStepLines: minStepLines!, outputMarkers: markers!, maxReworks: maxReworks! }, errors };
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

/** Outputs the task declares: the items after an output marker line (inline «Outputs: a, b» or the «- item» lines below it). */
export function declaredOutputs(prompt: string, markers: readonly string[]): string[] {
  const out: string[] = [];
  const lines = prompt.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const marker = markers.find((m) => line.toLowerCase().startsWith(m));
    if (!marker) continue;
    const inline = line.slice(marker.length).trim();
    if (inline) out.push(...inline.split(/[,·]/u).map((s) => s.trim()).filter(Boolean));
    for (let j = i + 1; j < lines.length; j++) {
      const item = /^\s*[-*]\s+(.+)$/u.exec(lines[j]!);
      if (!item) break;
      out.push(item[1]!.trim());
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
export function chooseSubagentBody(prompt: string, policy: SubagentGraphBodyPolicy | null): SubagentBodyPick {
  if (!policy) return { body: 'loop', reason: 'policy unreadable', steps: 0, outputs: [] };
  const steps = countStepLines(prompt);
  const outputs = declaredOutputs(prompt, policy.outputMarkers);
  if (!policy.enabled) return { body: 'loop', reason: 'disabled in policy', steps, outputs };
  if (steps >= policy.minStepLines) return { body: 'graph', reason: `${steps} step lines ≥ ${policy.minStepLines}`, steps, outputs };
  if (outputs.length) return { body: 'graph', reason: `declared outputs: ${outputs.join(', ')}`, steps, outputs };
  return { body: 'loop', reason: `plain task (${steps} step lines · no declared outputs)`, steps, outputs };
}

export type SubagentExit = 'done' | 'abnormal' | 'incomplete' | 'preface' | 'same-reply' | 'cap-spent';

export interface SubagentGraphBodyDeps {
  readonly taskId: string;
  readonly agent: string;
  /** One step of the subagent's own tool loop (its LLM and tools) — returns the step's answer. */
  runOnce(): Promise<string>;
  /** Append a user turn before the next step. */
  pushUser(text: string): void;
  /** Tool calls so far (a step with none that only announces is a preface). */
  toolCount(): number;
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
  let calls = 0;
  let continues = 0;
  let reworks = 0;
  let lastText = '';
  let lastExit: SubagentExit = 'done';
  let next: { kind: 'continue' | 'preface' | 'rework'; missing?: readonly string[] } | undefined;
  let stopWhy = '';
  const seen = new Set<string>();
  const work = async (_ctx: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    if (calls > 0) {
      if (next?.kind === 'rework') deps.pushUser(`Your answer is missing declared outputs: ${next.missing!.join(', ')}. Produce them now, then give the final answer.`);
      else deps.pushUser(next?.kind === 'preface' ? deps.prefacePrompt : deps.continuePrompt);
      if (next?.kind !== 'rework') continues++;
    }
    const before = deps.toolCount();
    const text = await deps.runOnce();
    calls++;
    const key = text.trim();
    lastExit = seen.has(key) ? 'same-reply' : deps.classify(text, deps.toolCount() - before);
    seen.add(key);
    lastText = text;
    next = lastExit === 'preface' ? { kind: 'preface' } : { kind: 'continue' };
    if (lastExit === 'same-reply') stopWhy = 'same reply twice — no progress';
    else if (deps.continueCap - continues <= 0 && (lastExit === 'incomplete' || lastExit === 'preface')) {
      stopWhy = `continue cap ${deps.continueCap} spent`;
      lastExit = 'cap-spent';
    }
    return { ok: true, outcome: 'ok', result: { exit: lastExit, continues_left: deps.continueCap - continues, steps: calls, chars: text.length } };
  };
  const verify = async (): Promise<InProcessHandlerResult> => {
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
  const run = deps.runGraph ?? (await import('../graph-runner/runner.js')).runGraph;
  debug.log('agent.body', 'graph-run', { taskId: deps.taskId, agent: deps.agent, template: policy.template, reason: pick.reason });
  let state: Awaited<ReturnType<typeof run>>;
  try {
    state = await run(policy.template, { quiet: true, input: { task: deps.taskId, agent: deps.agent, steps: pick.steps, outputs: pick.outputs.length },
      deps: { ...(deps.root ? { root: deps.root } : {}), inProcessHandlers: { 'subagent-work': work, 'subagent-verify': verify } } } as Parameters<typeof run>[1]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (calls === 0) throw new SubagentGraphBodyNotStarted(message);
    debug.log('agent.body', 'graph-error', { taskId: deps.taskId, calls, error: message }, { level: 'warn' });
    return { text: `${deps.incompleteLine(`graph body error: ${message.slice(0, 160)}`, continues)}\n${lastText}`, status: 'error', terminal: undefined, path: [], runId: undefined };
  }
  if (calls === 0) throw new SubagentGraphBodyNotStarted(`graph ended ${state.status} before the work node ran`);
  const stopped = state.path.includes('stopped');
  const terminal = stopped ? 'stopped' : state.path.at(-1);
  debug.log('agent.body', 'graph-done', { taskId: deps.taskId, runId: state.runId, status: state.status, terminal, steps: calls, continues, reworks, exit: lastExit });
  const text = terminal === 'done' && state.status === 'done' ? lastText
    : `${deps.incompleteLine(stopWhy || `graph body ${state.status}${terminal ? ` at ${terminal}` : ''}`, continues)}\n${lastText}`;
  return { text, status: state.status, terminal, path: state.path, runId: state.runId };
}
