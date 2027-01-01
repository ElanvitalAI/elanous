// CHILD-HARNESS-RUNS-GRAPH (0.4.5 P0 · 대표 12-04 01:08 «하니스 그래프 러너 통합을 끝까지 된 상황에서 서브에이전트·하니스 자식이 쓰이게»).
//
// S: since #42322 the harness graph (si-pipeline via runGraph) is the default self-implement engine, and every capsule of a
//    fleet batch has its own worktree, process, lease and run-to-completion loop (src/worker/fleet-child-harness.ts).
// C: the capsule's runtime was `eln agent --json '{goal}'` — one core turn plus same-session continues. The harness graph never
//    ran inside a child: no run ledger graph events, no node-kind distribution, no gate/review/open-pr from a child.
// Q: how does a capsule run the harness graph — in parallel with its siblings (never the per-seat harness queue), with the
//    capsule semantics kept, and with the driver choice declared rather than flagged?
// A: an ENGINE per runtime, declared in graphs/policies/worker-fleet.yaml `drivers.child-harness.engines`. Engine `graph` = the
//    capsule process is the harness-internal self-implement door (one process, one goal file, runGraph over si-pipeline in
//    that process — not queued) and its end is the graph's terminal: the JSON `{stage, ok, runId}` it prints, judged by the
//    graph YAML's own `terminal_status` (no second list of «good» stages). Engine `agent` = the old continue loop. The
//    default runtime is `graph`, so a batch runs the graph by default (no flag).
// 세 얼굴: 관측 = the run ledger of the child's runId (graph events · node kinds · launch door fleet-batch) ⊕ the capsule's end line
//          `graph <stage> · run <id> · pr <url>` · 판단 근거 = the graph YAML's terminal_status ⊕ the policy's engines map ·
//          수복과 인계 = a failed terminal is an incomplete end naming the stage and run id (run-doctor reads that run's ledger).
import { redactSecretText } from '../debug/secret-redaction.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { TYPES_NOT_CHECKED_END } from '../kit/receipt/types-answer.js';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readGraphFile } from '../graph-v2/graph-document.js';
import type { GoalPhaseTiming, GoalTimeoutPhase } from '../kit/fleet-conductor/execution-yield.js';
import type { GraphRunState } from '../graph-runner/runner-types.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';
import { nodeFailureText, type FailureNodeRecord } from '../graph-runner/failure-reason.js';
import { unionMember, type UnionMember } from './union-member.js';

export const CHILD_HARNESS_ENGINES = ['agent', 'graph'] as const;
export type ChildHarnessEngine = (typeof CHILD_HARNESS_ENGINES)[number];

/** drivers.child-harness `engines:` ⊕ `graph_engine:` — every value lives in the policy file. */
export interface ChildHarnessEngineSettings {
  /** runtime name → engine. A runtime the map does not name runs on `agent` (the continue loop). */
  readonly codeVerbRuntime?: string;
  readonly engines: Readonly<Record<string, ChildHarnessEngine>>;
  /** The graph the `graph` engine walks (repo-relative) — its terminal_status says which terminal is done. */
  readonly graph: string;
  /** Launch entrance the child's run ledger stamps (src/harness/launch-stamp.ts ENTRANCE_TO_DOOR). */
  readonly entrance: string;
  /** Goal file name inside the capsule's scratch dir (the `{goal_file}` argv slot). */
  readonly goalFile: string;
  /** CHILD-HARNESS-DONE-NEEDS-ARTIFACT: what a «done» must leave behind — graph terminal → artifact · agent engine done → artifact. */
  readonly doneArtifact: { readonly graph: Readonly<Record<string, DoneArtifact>>; readonly agent: DoneArtifact | null;
    /** Per-runtime artifact of an agent-engine «done» (a document body = `envelope` · no PR) — wins over `agent`. */
    readonly runtime: Readonly<Record<string, DoneArtifact>> };
  /** ELAN-DOCUMENT-BODY: the generic body selector — the deliverable kind an Elan declares (task.organs.deliverable) → the runtime
   *  its body runs (code → the PR pipeline · document/data/media → the document body). */
  readonly deliverableRuntime: Readonly<Record<string, string>>;
  /** HETERO-M1-WORKGRAPH-RUNTIME: top-level names under a plain body's artifacts dir never handed over (state · debug dirs). */
  readonly handoffExclude?: readonly string[];
}

/** ELAN-BODY-NO-GIT-WORKDIR: does a body of this deliverable kind need a git checkout? Only a body whose «done» is a PR (a code body)
 *  works in a worktree of the repo; an envelope body (document · data · media) works in its own contract dir — a single-machine
 *  user's plain folder is enough. The answer comes from the policy (deliverable_runtime → done_artifact), never from the kind's name. */
export function bodyNeedsCheckout(s: ChildHarnessEngineSettings, kind: string): boolean {
  const runtime = s.deliverableRuntime[kind];
  if (!runtime) return true; // an undeclared kind is refused at spawn — never assumed to be a plain body
  return (s.doneArtifact.runtime[runtime] ?? s.doneArtifact.agent) !== 'envelope';
}

export const DONE_ARTIFACTS = ['pr', 'envelope'] as const;
export type DoneArtifact = (typeof DONE_ARTIFACTS)[number];

export function parseChildHarnessEngineSettings(raw: unknown): { settings: ChildHarnessEngineSettings | null; errors: string[] } {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const engines: Record<string, ChildHarnessEngine> = {};
  if (d.engines !== undefined) {
    if (!d.engines || typeof d.engines !== 'object' || Array.isArray(d.engines)) errors.push('drivers.child-harness.engines: a mapping runtime → engine is required');
    else for (const [rt, eng] of Object.entries(d.engines as Record<string, unknown>)) {
      if (typeof eng === 'string' && (CHILD_HARNESS_ENGINES as readonly string[]).includes(eng)) engines[rt] = eng as ChildHarnessEngine;
      else errors.push(`drivers.child-harness.engines.${rt}: one of ${CHILD_HARNESS_ENGINES.join(' | ')} is required`);
    }
  }
  const g = (d.graph_engine && typeof d.graph_engine === 'object' ? d.graph_engine : {}) as Record<string, unknown>;
  const str = (k: string): string => {
    const v = g[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    errors.push(`drivers.child-harness.graph_engine.${k}: a non-empty string is required`);
    return '';
  };
  const graph = str('graph');
  const entrance = str('entrance');
  const goalFile = str('goal_file');
  if (goalFile && (goalFile.includes('/') || goalFile.includes('..'))) errors.push('drivers.child-harness.graph_engine.goal_file: a bare file name is required');
  const da = (d.done_artifact && typeof d.done_artifact === 'object' ? d.done_artifact : {}) as Record<string, unknown>;
  const isArtifact = (v: unknown): v is DoneArtifact => typeof v === 'string' && (DONE_ARTIFACTS as readonly string[]).includes(v);
  const graphArtifacts: Record<string, DoneArtifact> = {};
  if (da.graph !== undefined) {
    if (!da.graph || typeof da.graph !== 'object' || Array.isArray(da.graph)) errors.push('drivers.child-harness.done_artifact.graph: a mapping terminal → artifact is required');
    else for (const [t, a] of Object.entries(da.graph as Record<string, unknown>)) {
      if (isArtifact(a)) graphArtifacts[t] = a; else errors.push(`drivers.child-harness.done_artifact.graph.${t}: one of ${DONE_ARTIFACTS.join(' | ')} is required`);
    }
  }
  let agentArtifact: DoneArtifact | null = null;
  if (da.agent !== undefined && da.agent !== null) {
    if (isArtifact(da.agent)) agentArtifact = da.agent; else errors.push(`drivers.child-harness.done_artifact.agent: one of ${DONE_ARTIFACTS.join(' | ')} is required`);
  }
  const runtimeArtifacts: Record<string, DoneArtifact> = {};
  if (da.runtime !== undefined) {
    if (!da.runtime || typeof da.runtime !== 'object' || Array.isArray(da.runtime)) errors.push('drivers.child-harness.done_artifact.runtime: a mapping runtime → artifact is required');
    else for (const [rt, a] of Object.entries(da.runtime as Record<string, unknown>)) {
      if (isArtifact(a)) runtimeArtifacts[rt] = a; else errors.push(`drivers.child-harness.done_artifact.runtime.${rt}: one of ${DONE_ARTIFACTS.join(' | ')} is required`);
    }
  }
  const deliverableRuntime: Record<string, string> = {};
  if (d.deliverable_runtime !== undefined) {
    if (!d.deliverable_runtime || typeof d.deliverable_runtime !== 'object' || Array.isArray(d.deliverable_runtime)) errors.push('drivers.child-harness.deliverable_runtime: a mapping deliverable kind → runtime is required');
    else for (const [k, v] of Object.entries(d.deliverable_runtime as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) deliverableRuntime[k] = v.trim(); else errors.push(`drivers.child-harness.deliverable_runtime.${k}: a runtime name is required`);
    }
  }
  const handoffExclude: string[] = [];
  if (d.handoff_exclude !== undefined) {
    if (!Array.isArray(d.handoff_exclude) || !d.handoff_exclude.every((v) => typeof v === 'string' && v.trim() && !v.includes('/') && v !== '..')) {
      errors.push('drivers.child-harness.handoff_exclude: a list of bare names is required');
    } else handoffExclude.push(...(d.handoff_exclude as string[]).map((v) => v.trim()));
  }
  return errors.length > 0 ? { settings: null, errors }
    : { settings: { ...(typeof d.code_verb_runtime === 'string' && d.code_verb_runtime.trim() ? { codeVerbRuntime: d.code_verb_runtime.trim() } : {}), engines, graph, entrance, goalFile, doneArtifact: { graph: graphArtifacts, agent: agentArtifact, runtime: runtimeArtifacts }, deliverableRuntime, handoffExclude }, errors };
}

export function loadChildHarnessEngineSettings(path: string): ChildHarnessEngineSettings {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, unknown> } | null;
  const parsed = parseChildHarnessEngineSettings(doc?.drivers?.['child-harness']);
  if (!parsed.settings) throw new Error(parsed.errors.join('; '));
  return parsed.settings;
}

export function childHarnessEngineFor(settings: ChildHarnessEngineSettings, runtime: string): ChildHarnessEngine {
  return settings.engines[runtime] ?? 'agent';
}

/** The graph's terminal_status: terminal node → done | failed. Read from the graph YAML (repo-relative to `root`). */
export function graphTerminalStatus(graphPath: string, root: string): Readonly<Record<string, 'done' | 'failed'>> {
  const abs = isAbsolute(graphPath) ? graphPath : join(root, graphPath);
  if (!existsSync(abs)) throw new Error(`child-harness graph engine: graph ${graphPath} not found under ${root}`);
  const doc = readGraphFile(abs) as { terminal_status?: unknown; unit?: { exits?: unknown } } | null;
  // CHILD-HARNESS-VERB-UNITS: a verb unit (graphs/units/verbs/*) declares its exits in `unit:` — `done` is done, every other exit
  // (rework · needs-human · failed) is not a finished body
  const exits = doc?.unit?.exits;
  const ts = doc?.terminal_status ?? (Array.isArray(exits) && exits.includes('done')
    ? Object.fromEntries(exits.filter((e): e is string => typeof e === 'string').map((e) => [e, e === 'done' ? 'done' : 'failed'])) : undefined);
  if (!ts || typeof ts !== 'object') throw new Error(`child-harness graph engine: ${graphPath} declares no terminal_status`);
  const out: Record<string, 'done' | 'failed'> = {};
  for (const [k, v] of Object.entries(ts as Record<string, unknown>)) if (v === 'done' || v === 'failed') out[k] = v;
  return out;
}

/** Fill the graph runtime's argv: `{goal_file}` = the capsule's goal file · `{goal}` is refused (a goal never rides argv here). */
export function fillGraphRuntimeArgv(argv: readonly string[], goalFilePath: string): string[] {
  if (argv.some((a) => a.includes('{goal}'))) throw new Error('graph engine runtime: use {goal_file}, not {goal} (a goal is a file, never an argv word)');
  if (!argv.some((a) => a.includes('{goal_file}'))) throw new Error('graph engine runtime: the argv has no {goal_file} slot');
  return argv.map((a) => a.split('{goal_file}').join(goalFilePath));
}

/** What the graph run printed: the last JSON line with a string `stage` (self implement --json). */
export interface GraphRunEnd {
  readonly stage: string | null;
  readonly ok: boolean;
  readonly runId: string | null;
  readonly prUrl: string | null;
  readonly prNumber: number | null;
  readonly branch: string | null;
  readonly detail: string | null;
  /** Selected by the fleet, not inferred from the child's generic terminal detail. */
  readonly worktreeDelivery?: string | null;
  readonly implementationSummary?: string | null;
  /** `graph` when the run walked runGraph (the default since #42322) · `legacy` when something asked for the old chain. */
  readonly engine: string | null;
  /** The runGraph ledger id (`si-<run>`) — `<stateRoot>/graph-runs/<graph>/<id>.json` holds the walked path. */
  readonly graphRunId: string | null;
}

export function parseGraphRunEnd(out: string): GraphRunEnd {
  for (const line of out.trim().split('\n').reverse()) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      const j = JSON.parse(t) as Record<string, unknown>;
      if (typeof j.stage !== 'string') continue;
      const s = (k: string): string | null => (typeof j[k] === 'string' && (j[k] as string) ? (j[k] as string) : null);
      return { stage: j.stage, ok: j.ok === true, runId: s('runId'), prUrl: s('prUrl'), branch: s('branch'),
        prNumber: typeof j.prNumber === 'number' ? j.prNumber : null, detail: s('detail') ?? s('error'),
        ...(s('implementationSummary') ? { implementationSummary: s('implementationSummary') } : {}), engine: s('engine'), graphRunId: s('graphRunId') };
    } catch { /* not JSON */ }
  }
  return { stage: null, ok: false, runId: null, prUrl: null, prNumber: null, branch: null, detail: null, engine: null, graphRunId: null };
}

// ---------- node-kind distribution (the run ledger's walked path × the graph's node kinds) ----------

/** Pure: how many steps of each node kind a walked path took (path = node ids in order · kinds = node id → kind). Terminal
 *  nodes count under their own kind too; an id the graph does not name counts as `unknown`. Keys sorted. */
export function nodeKindDistribution(path: readonly string[], kinds: Readonly<Record<string, string>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of path) { const k = kinds[id] ?? 'unknown'; out[k] = (out[k] ?? 0) + 1; }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** node id → kind from a graph YAML (`nodes: [{node_id, kind}]`). */
export function graphNodeKinds(graphPath: string, root: string): Record<string, string> {
  const abs = isAbsolute(graphPath) ? graphPath : join(root, graphPath);
  const doc = readGraphFile(abs) as { nodes?: unknown } | null;
  const out: Record<string, string> = {};
  for (const n of Array.isArray(doc?.nodes) ? (doc.nodes as unknown[]) : []) {
    const r = n as { node_id?: unknown; kind?: unknown };
    if (typeof r?.node_id === 'string' && typeof r.kind === 'string') out[r.node_id] = r.kind;
  }
  return out;
}

/** The walked path of one runGraph ledger (`<stateRoot>/graph-runs/<graphId>/<graphRunId>.json` · field `path`) — null when unreadable. */
export function readGraphRunPath(stateRoot: string, graphId: string, graphRunId: string): string[] | null {
  if (!/^[A-Za-z0-9._-]+$/.test(graphId) || !/^[A-Za-z0-9._-]+$/.test(graphRunId)) return null;
  try {
    const j = JSON.parse(readFileSync(join(stateRoot, 'graph-runs', graphId, `${graphRunId}.json`), 'utf8')) as { path?: unknown };
    return Array.isArray(j.path) && j.path.every((x) => typeof x === 'string') ? (j.path as string[]) : null;
  } catch { return null; }
}

/** Read the last failed node from the runner ledger; missing or corrupt evidence stays explicit. */
export function readGraphRunFailure(stateRoot: string, graphId: string, graphRunId: string, kinds: Readonly<Record<string, string>>): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(graphId) || !/^[A-Za-z0-9._-]+$/.test(graphRunId)) return null;
  try {
    const run = JSON.parse(readFileSync(join(stateRoot, 'graph-runs', graphId, `${graphRunId}.json`), 'utf8')) as { nodes?: FailureNodeRecord[]; reason?: string };
    const node = Array.isArray(run.nodes) ? [...run.nodes].reverse().find((n) => n && n.ok === false && typeof n.nodeId === 'string') : undefined;
    if (!node) return null;
    const message = nodeFailureText(node) || run.reason || 'no error recorded';
    // open-pr wraps the PR manager's cause below a checkout location. Retain the operation without Git stderr.
    let why = message.match(/^self-implement PR push 실패:/m)?.[0] ?? message.split('\n')[0]!.trim();
    if (/^implement-abort=no-diff\b/u.test(message)) {
      // Use the same disclosure bound as the fleet's no-change answer, after redaction.
      const policy = parseYaml(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8')) as { autopsy?: { no_change_answer_max_chars?: unknown } };
      const max = policy.autopsy?.no_change_answer_max_chars;
      if (typeof max !== 'number' || !Number.isSafeInteger(max) || max <= 0) throw new Error('autopsy.no_change_answer_max_chars must be a positive integer');
      why = [...redactSecretText(message)].slice(0, max).join('').trim();
    }
    return `failed node ${node.nodeId} (${kinds[node.nodeId] ?? 'unknown'}): ${why}`;
  } catch { return null; }
}

/** `kinds agent 2 · gate 2 · git 2 · judge 1` — the one-line distribution the capsule end carries. */
export function nodeKindLine(dist: Readonly<Record<string, number>>): string {
  const parts = Object.entries(dist).map(([k, n]) => `${k} ${n}`);
  return parts.length > 0 ? `kinds ${parts.join(' · ')}` : 'kinds none';
}

/** The capsule's one end line for a graph run (the batch envelope summary). */
export function graphEndLine(end: GraphRunEnd, kinds?: string | null): string {
  return [`graph ${end.stage ?? 'no-terminal'}`, `engine ${end.engine ?? 'unknown'}`, `run ${end.runId ?? 'none'}`,
    ...(end.graphRunId ? [`graph-run ${end.graphRunId}`] : []), ...(kinds ? [kinds] : []), ...(end.prUrl ? [`pr ${end.prUrl}`] : []),
    ...(end.detail ? [end.detail.split('\n')[0]!.slice(0, 200)] : []),
    ...(end.stage === 'worktree-completed' && end.worktreeDelivery ? [`delivery path: ${end.worktreeDelivery}`] : []),
    ...(end.implementationSummary?.trim() ? [`implementation explanation: ${end.implementationSummary.trim()}`] : [])].join(' · ');
}

/** Judge a graph run's end by the graph's own terminal_status: done terminal → done · failed terminal / none → blocked. */
export function judgeGraphRunEnd(end: GraphRunEnd, exitCode: number | null, terminals: Readonly<Record<string, 'done' | 'failed'>>, stopped: string | null, kinds?: string | null): ChildHarnessContinueResult {
  const reply = graphEndLine(end, kinds);
  const base = { turns: 1, sessionId: end.runId, reply,
    ...(end.stage === 'worktree-completed' && end.detail === 'tests not finished — PR check decides' ? { repairTestsNotFinished: true as const } : {}),
    ...(end.stage === 'worktree-completed' && end.detail === TYPES_NOT_CHECKED_END ? { typesNotChecked: true as const } : {}) };
  if (stopped !== null) return { ...base, state: 'blocked', reason: `stopped: ${stopped}` };
  if (end.stage === null) return { ...base, state: 'blocked', reason: `graph run printed no terminal (exit ${exitCode ?? 'signal'})` };
  if (end.stage === 'error') return { ...base, state: 'blocked', reason: end.detail ?? 'graph runner aborted (failure detail unavailable)' };
  const status = terminals[end.stage];
  if (status === 'done') return { ...base, state: 'done', reason: `terminal ${end.stage} (done)` };
  if (status === 'failed') return { ...base, state: 'blocked', reason: `terminal ${end.stage} (failed)` };
  return { ...base, state: 'blocked', reason: `stage ${end.stage} is not a terminal of the graph` };
}

// ---------- done needs its artifact (CHILD-HARNESS-DONE-NEEDS-ARTIFACT) ----------

/** The PR a reply names: the last `…/pull/<n>` URL, else the last `#<n>` (n ≥ 2 digits) — null when it names none. */
export function prRefInReply(reply: string): string | null {
  const urls = [...reply.matchAll(/https?:\/\/[^\s)>\]]+\/pull\/(\d+)/g)];
  if (urls.length > 0) return urls.at(-1)![1]!;
  const nums = [...reply.matchAll(/(?:^|[\s(])#(\d{2,})\b/g)];
  return nums.length > 0 ? nums.at(-1)![1]! : null;
}

/** Does a PR exist? true · false · null (cannot check — gh missing / offline). */
export type PrExists = (ref: string) => boolean | null;

/** Why a «done» reply is not a completion yet. null = PR, pushed SHA and receipt path are all named and the PR check returned true. */
export function doneArtifactGap(reply: string, prExists: PrExists): string | null {
  const pr = prRefInReply(reply);
  const sha = reply.match(/\bsha\s+([0-9a-f]{7,40})\b/i)?.[1] ?? null;
  const receipt = reply.match(/\breceipt\s+(\S+)/i)?.[1]?.replace(/[),.;]+$/, '') ?? null;
  if (!pr) return 'done without artifact: no PR named';
  if (!sha) return 'done without artifact: no pushed SHA';
  if (!receipt) return 'done without artifact: no receipt path';
  const seen = prExists(pr);
  if (seen === false) return `done without artifact: PR ${pr} not found`;
  if (seen !== true) return `done without artifact: PR ${pr} unverified`;
  return null;
}

export interface UnionMemberReceipt {
  readonly member: UnionMember;
  readonly receipt: string | null;
  readonly kind: 'graph' | 'code' | 'envelope' | 'workspace' | 'none';
  readonly status: 'done' | 'blocked' | 'budget' | 'failed';
}

export function attachUnionMemberReceipt(
  result: ChildHarnessContinueResult,
  member: UnionMember | undefined,
  receipt?: { readonly receipt?: string | null; readonly kind?: UnionMemberReceipt['kind'] },
): ChildHarnessContinueResult {
  if (member === undefined) return result;
  const validMember = unionMember(member);
  const receiptValue = typeof receipt?.receipt === 'string' && receipt.receipt.trim() ? receipt.receipt.trim() : null;
  const kind: UnionMemberReceipt['kind'] = receiptValue ? (receipt?.kind ?? 'graph') : (receipt?.kind ?? 'none');
  return {
    ...result,
    member: validMember,
    memberReceipt: { member: validMember, receipt: receiptValue, kind, status: result.state },
  };
}

/** Pure: a «done» end whose required artifact is missing becomes blocked (the capsule then keeps its worktree for autopsy).
 *  Not done, or no artifact required → unchanged. PR named and exists → done. PR named but cannot be checked → done, reason
 *  says unverified. PR named and absent, or no PR named → blocked «done without artifact: …». */
export function requireDoneArtifact(end: ChildHarnessContinueResult, artifact: DoneArtifact | null, prRef: string | null, prExists: PrExists,
  envelopes: () => readonly string[] = () => []): ChildHarnessContinueResult {
  if (end.state !== 'done' || artifact === null) return end;
  const blockWith = (reason: string): ChildHarnessContinueResult => ({
    ...end,
    state: 'blocked',
    reason,
    ...(end.memberReceipt ? { memberReceipt: { ...end.memberReceipt, status: 'blocked' } } : {}),
  });
  // a document body's «done» = at least one valid elan-artifact@1 envelope in its artifacts dir (no PR · GitHub never asked)
  if (artifact === 'envelope') {
    const ids = envelopes();
    if (!ids.length) return blockWith(`done without artifact: no elan-artifact@1 envelope (${end.reason})`);
    // the checked evidence rides the result the Elan judges (its reply is prose — 12-04 demo run11 aws2: hint-free units, the bodies
    // wrote valid envelopes but never said «elan-artifact@1» in their reply, so the pack's artifact judge failed every body)
    const checked = `checked: elan-artifact@1 envelope(s) ${ids.join(' · ')}`;
    return { ...end, reply: end.reply ? `${end.reply}\n${checked}` : checked, reason: `${end.reason} · ${checked}` };
  }
  if (prRef === null) return blockWith(`done without artifact: no PR named (${end.reason})`);
  const seen = prExists(prRef);
  if (seen === false) return blockWith(`done without artifact: PR ${prRef} not found (${end.reason})`);
  return seen === null ? { ...end, reason: `${end.reason} · PR ${prRef} unverified` } : { ...end, reason: `${end.reason} · PR ${prRef}` };
}

// ---------- follow the capsule's latest walk (fleet 12-04 04:4x: 7/8 envelopes «timeout · graph no-terminal · run none» while
// the supervisor's re-walk (si-run-<run>-2) had opened the PR) ----------

/** The run a capsule launched, read from its run ledger (`<stateRoot>/run-ledger/run-*.jsonl` · the run-origin actor
 *  `fleet-capsule:<id>` the driver stamps) ⊕ the last PR URL that ledger names. Files older than `sinceMs` are skipped. */
export function findCapsuleRun(stateRoot: string, capsuleId: string, sinceMs: number): { runId: string; prUrl: string | null } | null {
  const dir = join(stateRoot, 'run-ledger');
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.startsWith('run-') && n.endsWith('.jsonl')); } catch { return null; }
  const actor = `"actor":"fleet-capsule:${capsuleId}"`;
  for (const name of names) {
    const file = join(dir, name);
    try {
      if (statSync(file).mtimeMs < sinceMs) continue;
      const text = readFileSync(file, 'utf8');
      if (!text.includes(actor)) continue;
      const urls = [...text.matchAll(/https:\/\/[^"\s\\]+\/pull\/\d+/g)];
      return { runId: name.slice(0, -'.jsonl'.length), prUrl: urls.at(-1)?.[0] ?? null };
    } catch { /* unreadable ledger — next */ }
  }
  return null;
}

/** The latest walk of a run: `si-<run>`, `si-<run>-2` … — the highest one whose ledger exists (null when none). */
export function latestGraphWalk(stateRoot: string, graphId: string, runId: string): string | null {
  const base = `si-${runId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
  const exists = (id: string): boolean => existsSync(join(stateRoot, 'graph-runs', graphId, `${id}.json`));
  if (!exists(base)) return null;
  let last = base;
  for (let n = 2; exists(`${base}-${n}`); n++) last = `${base}-${n}`;
  return last;
}

/** When a killed CLI cannot print its run ID and its run-origin ledger is absent, use only a unique runner PID. */
export function findGraphWalkByPid(stateRoot: string, graphId: string, pid: number | undefined, sinceMs: number): string | null {
  if (!pid || !/^[A-Za-z0-9._-]+$/.test(graphId)) return null;
  const dir = join(stateRoot, 'graph-runs', graphId);
  try {
    const found = readdirSync(dir).filter(n => n.endsWith('.json')).flatMap(n => {
      try {
        const file = join(dir, n);
        if (statSync(file).mtimeMs < sinceMs) return [];
        const state = JSON.parse(readFileSync(file, 'utf8')) as GraphRunState;
        return state.pid === pid && state.graphId === graphId && state.runId === n.slice(0, -5) ? [state.runId] : [];
      } catch { return []; }
    });
    return found.length === 1 ? found[0]! : null;
  } catch { return null; }
}

export interface CapsuleStageTiming {
  readonly node: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly minutes: number | null;
}

/** The runner's recorded node spans, including an interrupted active node without an invented end time. */
export function readCapsuleStageTimings(stateRoot: string, graphId: string, graphRunId: string): CapsuleStageTiming[] {
  if (!/^[A-Za-z0-9._-]+$/.test(graphId) || !/^[A-Za-z0-9._-]+$/.test(graphRunId)) return [];
  try {
    const run = JSON.parse(readFileSync(join(stateRoot, 'graph-runs', graphId, `${graphRunId}.json`), 'utf8')) as GraphRunState;
    const wanted = new Set(['implement', 'gate', 'review', 'rework', 'main-sync', 'regate', 'open-pr']);
    const span = (node: string, startedAt: string | undefined, endedAt?: string): CapsuleStageTiming | null => {
      const start = Date.parse(startedAt ?? ''), end = endedAt ? Date.parse(endedAt) : null;
      if (!wanted.has(node) || !startedAt || !Number.isFinite(start) || (end !== null && (!Number.isFinite(end) || end < start))) return null;
      return { node, startedAt, endedAt: endedAt ?? null, minutes: end === null ? null : (end - start) / 60_000 };
    };
    const rows = (run.nodes ?? []).filter(n => n.executed).map(n => span(n.nodeId, n.startedAt, n.endedAt)).filter((n): n is CapsuleStageTiming => n !== null);
    const active = run.currentNode && span(run.currentNode.nodeId, run.currentNode.startedAt);
    if (active && !rows.some(n => n.node === active.node && n.startedAt === active.startedAt)) rows.push(active);
    return rows;
  } catch { return []; }
}

/** Read only measured spans in the capsule's active self-implement walk. */
export function readCapsulePhaseTimings(stateRoot: string, graphId: string, runId: string, launchedAt: number, now: number): {
  phases: GoalPhaseTiming[]; active: GoalPhaseTiming;
} | undefined {
  const walk = latestGraphWalk(stateRoot, graphId, runId);
  if (!walk) return undefined;
  const phaseOf = (node: string): GoalTimeoutPhase | undefined => {
    switch (node) {
      case 'install': return 'install';
      case 'implement': case 'rework': return 'agent';
      case 'gate': case 'regate': case 'verify': return 'tests';
      default: return undefined;
    }
  };
  const span = (phase: GoalTimeoutPhase, from: number, to: number): GoalPhaseTiming | undefined =>
    from >= launchedAt && to >= from && to <= now ? { phase, minutes: (to - from) / 60_000 } : undefined;
  try {
    const run = JSON.parse(readFileSync(join(stateRoot, 'graph-runs', graphId, `${walk}.json`), 'utf8')) as GraphRunState;
    if (run.status !== 'running' || !run.currentNode) return undefined;
    const currentPhase = phaseOf(run.currentNode.nodeId);
    const activeStart = Date.parse(run.currentNode.startedAt);
    const active = currentPhase && span(currentPhase, activeStart, now);
    if (!active) return undefined;

    const phases = [active];
    for (const node of run.nodes) {
      const phase = phaseOf(node.nodeId);
      const end = Date.parse(node.endedAt ?? '');
      const timing = node.executed && phase && end <= activeStart && span(phase, Date.parse(node.startedAt ?? ''), end);
      if (timing) phases.push(timing);
    }
    // A resumed walk's startup interval includes work from the earlier walk.
    const boot = walk === `si-${runId}` && span('boot', launchedAt, Date.parse(run.startedAt ?? ''));
    if (boot) phases.push(boot);
    return { phases, active };
  } catch { return undefined; }
}

/** Fill what the process did not print (stopped · timed out · crashed) from the ledgers: run id · latest walk · PR. */
export function withLedgerFacts(end: GraphRunEnd, facts: { runId: string; prUrl: string | null } | null, latestWalk: string | null): GraphRunEnd {
  if (!facts && !latestWalk) return end;
  const prUrl = end.prUrl ?? facts?.prUrl ?? null;
  const prNumber = end.prNumber ?? (prUrl ? Number(/\/pull\/(\d+)/.exec(prUrl)?.[1]) || null : null);
  return { ...end, runId: end.runId ?? facts?.runId ?? null, graphRunId: latestWalk ?? end.graphRunId, prUrl, prNumber,
    engine: end.engine ?? (latestWalk ? 'graph' : null) };
}
