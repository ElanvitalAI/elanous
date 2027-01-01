// WEAVE-PLAY-CORE ⊕ WEAVE-PLAY-LIVE-EDIT (M0) · 내부 문서 `WEAVE-PLAY` — ▶ Play a weave in the sim universe.
//
// S: a weave author could only «데모 실행» a stored graph against real providers — no partial run, no breakpoint, no way to
//    try a value mid-run, no way to see what the run would have sent.
// C: the runner already resumes a saved run from a node (`resumeRunId` ⊕ `fromNodeId`), stops on a signal and reports every
//    node through `nodeLifecycle`; the sim world (sim-world.ts) fakes every outside door.
// Q: Play · partial Play · breakpoint · live edit with no new node kind and no new execution path?
// A: `playWeave(input)` = one `runGraph` over a run-local copy of the v2 yaml in an isolated state root
//    (`<root>/weave-play/<playId>/`). Partial Play and live edit seed a saved run (a real primed run whose path is set to the
//    recorded/stubbed prefix) and resume it with `fromNodeId` — the runner's own resume path. A breakpoint aborts the signal
//    when the node before it leaves. The canonical graph and its stored copy are never written; a live edit writes a new
//    run-local copy and an intervention row (`play.jsonl`).
//
// 세 얼굴: 관측 = `play.jsonl` (start · intervention · result rows) ⊕ `play.json` (the last PlayResult ⊕ how to continue) ⊕ the
//          runner's own run state under `<playId>/state` / 판단 근거 = the assumption set ⊕ the runner's verdicts (status ·
//          path · outcomes) — nothing guessed / 수복과 인계 = a refused ask returns `{ ok:false, error }` (universe ≠ sim · unknown
//          node · nothing to continue) before any run starts; process.env is never touched.
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { loadChaosCatalog } from '../../kit/chaos-drill/catalog.js';
import { chaosReport, drillLedgerPath, readDrillLedger, runDrill } from '../../kit/chaos-drill/executor.js';
import { appendFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runWeavePlay } from '../../graph-runner/runner.js';
import { lintWeaveHumanDoors } from '../schema.js';
import { shippedText, shippedTextFile } from '../../graph-runner/shipped-graph.js';
import { defaultGraphsDir } from '../../self-implement/graphs-dir.js';
import { applyRecordedDecision, approvalDecisionPath } from '../../graph-runner/runner/approval.js';
import { loadGraphApprovalA3Policy } from '../../graph-runner/graph-approval-card.js';
import { dispatchDeclaredGraphExternalEvent } from '../../graph-runner/graph-events.js';
import { effectiveInstanceRoot, prodInstanceRoot } from '../../instance/resolve.js';
import type { GraphNodeLifecycleEvent, GraphRunOptions, GraphRunState } from '../../graph-runner/runner-types.js';
import type { RunStep } from '../../self-implement/run-step-types.js';
import { mergeAssumptions, pickSet } from '../../ux-sim/simkit/assumptions.js';
import type {
  ChaosCard, PlayAssumptionSet, PlayAssumptionsDoc, PlayIntervention, PlayOutput, PlayOverride, PlayResult, PlayUniverse,
} from '../../nexus/api/weave-play-wire.js';
import { parseGraphTemplateYaml, type GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import { lowerGraphV2 } from '../lower.js';
import { MANAGED_POD } from '../managed-pod-port.js';
import { loadWeavePlayPolicy, type WeavePlayPolicy } from './policy.js';
import { createFakeClock, createSimWorld, type SimBoundaryCall, type SimWorld } from './sim-world.js';
import { SCREEN_ACTION_CONTRACT, screenPreviewOutput, type ScreenRecording } from './screen-recording.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const PLAY_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface PlayWeaveInput {
  readonly chaosCards?: readonly ChaosCard[];
  /** The v2 graph text to play (a draft or the stored active version — the caller reads it). */
  readonly yaml: string;
  /** Instance root; Plays live under `<root>/weave-play/<playId>/`. */
  readonly root: string;
  readonly universe?: string;
  readonly set?: string;
  /** Stored `<graph>.play.yaml` (the caller reads it) and inline unsaved edits — inline wins by set name. */
  readonly stored?: PlayAssumptionsDoc;
  readonly assumptions?: PlayAssumptionsDoc;
  /** Use this set as is (edge scenarios) — skips set picking. */
  readonly setOverride?: PlayAssumptionSet;
  readonly from?: string;
  readonly recordedPlayId?: string;
  readonly stopBefore?: string;
  readonly continuePlayId?: string;
  readonly override?: PlayOverride;
  /** Who asked (intervention rows). */
  readonly by?: string;
  readonly playId?: string;
  readonly policy?: WeavePlayPolicy;
  /** IR graphs: the `recipes.yaml` sidecar text (commands never run in sim — stubbed by name). Absent = `{}`. */
  readonly recipes?: string;
  /** llm: replay — recorded cassette path. */
  readonly cassettePath?: string;
  /** RTCU-WEAVE-PLAY-NODE — recorded screen brains for `computer-use.run@1` nodes (absent = «녹화 없음» · pending). */
  readonly screenRecordings?: readonly ScreenRecording[];
  /** The recorded screen run this draft was made from. Its picture is shown when no step of this Play showed the screen:
   *  a draft that begins with the person's approval stops there, and the person should see what the approval is about. */
  readonly screenPreview?: ScreenRecording;
  /** WEAVE-OPS-PLAY-EDGES — require simulation stand-ins for every outside effect (auto-enabled for operations weaves). */
  readonly requireStandIns?: boolean;
}

/** Facts an edge judge reads beside the wire result (not on the wire). */
export interface PlayDetail {
  readonly calls: readonly SimBoundaryCall[];
  readonly visits: Readonly<Record<string, number>>;
  readonly visitCaps: Readonly<Record<string, number>>;
  readonly terminals: readonly string[];
  readonly lastNode: string | null;
  readonly stubbedHandlers: readonly string[];
  /** `freefall_act` calls that reached a recorded screen brain — input injection, must be 0. */
  readonly screenInputs?: number;
}

export type PlayWeaveOutcome =
  | { readonly ok: true; readonly play: PlayResult; readonly detail: PlayDetail }
  | { readonly ok: false; readonly error: string; readonly lines?: readonly string[] };

/** What `play.json` keeps so a Play can be read back, replayed from, or continued. */
interface PlayRecord {
  readonly result: PlayResult;
  readonly graphFile: string;
  readonly setUsed: PlayAssumptionSet;
  readonly clockMs: number;
  readonly runGraphId: string;
}

export function playDir(root: string, playId: string): string {
  if (!PLAY_ID.test(playId)) throw new Error(`invalid play id: ${playId}`);
  return join(root, 'weave-play', playId);
}

/** A past Play (GET /v1/graphs/<id>/play/<playId>) — undefined when none. */
export function readPlay(root: string, playId: string): PlayResult | undefined {
  return readRecord(root, playId)?.result;
}

function readRecord(root: string, playId: string): PlayRecord | undefined {
  if (!PLAY_ID.test(playId)) return undefined;
  const file = join(playDir(root, playId), 'play.json');
  if (!existsSync(file)) return undefined;
  return JSON.parse(readFileSync(file, 'utf8')) as PlayRecord;
}

export interface InjectPlayToTestInput {
  readonly yaml: string;
  readonly root: string;
  readonly testRoot: string;
  readonly playId: string;
  /** Event type declared by the weave's loop trigger. */
  readonly triggerId: string;
  readonly eventId: string;
}

export type InjectPlayToTestOutcome =
  | { readonly ok: true; readonly runId: string; readonly status: 'done'; readonly receiptPath: string }
  | { readonly ok: false; readonly error: string };

/** Deliver a recorded simulation's trigger through the normal test-universe event gate. */
export async function injectPlayToTest(input: InjectPlayToTestInput): Promise<InjectPlayToTestOutcome> {
  try {
    const record = readRecord(input.root, input.playId);
    if (!record || record.result.universe !== 'sim' || record.result.status !== 'done' || record.result.from
      || record.result.interventions.length || Object.keys(record.setUsed.vars ?? {}).length) {
      return { ok: false, error: 'Test injection requires a completed whole simulation of the unchanged weave.' };
    }
    if (record.result.graphHash !== sha256(input.yaml)) {
      return { ok: false, error: 'The weave changed since the simulation.' };
    }
    const testRoot = realpathSync(input.testRoot);
    const prodRoot = prodInstanceRoot();
    if (testRoot !== realpathSync(effectiveInstanceRoot()) || testRoot === prodRoot
      || (existsSync(prodRoot) && testRoot === realpathSync(prodRoot))) {
      return { ok: false, error: 'Test injection requires the active isolated test universe.' };
    }

    const dir = mkdtempSync(join(testRoot, 'weave-play-inject-'));
    try {
      const graphPath = join(dir, 'graph.yaml');
      writeFileSync(graphPath, input.yaml);
      const sidecar = join(playDir(input.root, input.playId), 'recipes.yaml');
      // The IR runner reads a sidecar even when the weave has no command recipes.
      writeFileSync(join(dir, 'recipes.yaml'), existsSync(sidecar) ? readFileSync(sidecar) : '{}\n');
      const delivery = await dispatchDeclaredGraphExternalEvent(graphPath, {
        eventId: input.eventId,
        type: input.triggerId,
        dedupeKey: JSON.stringify(['synthetic-play', input.playId, input.eventId]),
        at: new Date().toISOString(),
        payload: { ...record.setUsed.trigger, synthetic: true },
      }, { registryRoot: testRoot, stateRoot: testRoot, graphRunOptions: { quiet: true } });
      if (delivery.disposition === 'ignored') return { ok: false, error: delivery.reason };
      if (delivery.state?.status !== 'done') {
        return { ok: false, error: `Test injection did not finish: ${delivery.state?.status ?? delivery.disposition}.` };
      }
      return { ok: true, runId: delivery.runId, status: 'done', receiptPath: delivery.state.statePath };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function readReceipt(dir: string): { clockStart?: string } | undefined {
  try { return JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')) as { clockStart?: string }; } catch { return undefined; }
}

function ledgerRow(dir: string, row: Obj): void {
  appendFileSync(join(dir, 'play.jsonl'), `${JSON.stringify(row)}\n`);
}

/** The graph as a Play reads it — a weave (graph.yaml v2, lowered) or a harness IR graph (graph_id · node_id, run as is).
 *  `with` is the node's `with:` (v2) or its node-scoped `input:` (IR); both feed the same runner. */
export interface PlayGraph {
  readonly format: 'v2' | 'ir';
  readonly template: GraphTemplateSpec;
  readonly graphId: string;
  readonly entry: string;
  readonly terminals: readonly string[];
  readonly nodeIds: ReadonlySet<string>;
  /** Outcome keys a node can leave by, with their targets (declared order). */
  exits(nodeId: string): Array<{ outcome: string; to: string }>;
}

const withKey = (format: PlayGraph['format']) => format === 'v2' ? 'with' : 'input';
const nodeKey = (format: PlayGraph['format']) => format === 'v2' ? 'id' : 'node_id';

/** Read a v2 weave or an IR graph. Throws with the parser's lines on an invalid graph. The same text is read once per
 *  process (a Play and its edge scenarios share one lowering — lowering indexes unit directories). */
const PLAY_GRAPH_CACHE = new Map<string, PlayGraph>();
export function loadPlayGraph(yaml: string): PlayGraph {
  const key = sha256(yaml);
  const hit = PLAY_GRAPH_CACHE.get(key);
  if (hit) return hit;
  const graph = readPlayGraph(yaml);
  // Bounded: one entry per distinct graph text; the oldest goes first.
  if (PLAY_GRAPH_CACHE.size >= loadWeavePlayPolicy().sim.graphCacheMax) PLAY_GRAPH_CACHE.delete(PLAY_GRAPH_CACHE.keys().next().value!);
  PLAY_GRAPH_CACHE.set(key, graph);
  return graph;
}

function readPlayGraph(yaml: string): PlayGraph {
  const raw = parseYaml(yaml) as Obj | null;
  if (!isObj(raw)) throw new PlayGraphError(['graph: not a YAML map']);
  const format: PlayGraph['format'] = raw.apiVersion === 'elanous.dev/graph/v2' ? 'v2' : 'ir';
  let template: GraphTemplateSpec;
  if (format === 'v2') {
    const lowered = lowerGraphV2(yaml, { label: 'weave-play', trustedRecipes: shippedText(yaml) });
    if (!lowered.template || lowered.errors.length) throw new PlayGraphError(lowered.errors.map(e => `${e.path}: ${e.message}`));
    template = lowered.template;
  } else {
    // Same normalization the runner applies to an IR document (a command-less node is recipe `none`).
    const doc = { ...raw, nodes: Array.isArray(raw.nodes) ? raw.nodes.map(n => isObj(n) && !('recipe' in n) ? { ...n, recipe: 'none' } : n) : raw.nodes };
    const parsed = parseGraphTemplateYaml(stringifyYaml(doc), 'weave-play');
    if (!parsed.template || parsed.errors.length) throw new PlayGraphError(parsed.errors.map(e => `${e.path}: ${e.message}`));
    template = parsed.template;
  }
  const rawGraph = isObj(raw.graph) ? raw.graph : {};
  const graphId = format === 'v2' && typeof rawGraph.id === 'string' ? rawGraph.id : template.graphId;
  const rawEdges = Array.isArray(raw.edges) ? raw.edges.filter(isObj) : [];
  return {
    format, template, graphId, entry: template.entryNode, terminals: template.terminalNodes,
    nodeIds: new Set((Array.isArray(raw.nodes) ? raw.nodes.filter(isObj) : []).map(n => String(n[nodeKey(format)]))),
    exits: (nodeId) => {
      const out: Array<{ outcome: string; to: string }> = [];
      for (const edge of rawEdges) {
        if (edge.from !== nodeId) continue;
        if (typeof edge.to === 'string') out.push({ outcome: 'ok', to: edge.to });
        if (isObj(edge.map)) for (const [k, v] of Object.entries(edge.map)) if (typeof v === 'string') out.push({ outcome: k, to: v });
      }
      return out;
    },
  };
}

export class PlayGraphError extends Error {
  constructor(readonly lines: readonly string[]) { super(`graph-invalid: ${lines.join('; ')}`); }
}

/** The run-local copy: a set's `vars` (and a live edit) merged into nodes' `with:`/`input:` — the canonical text is not touched. */
function withOverrides(yaml: string, format: PlayGraph['format'], overrides: Readonly<Record<string, Readonly<Record<string, unknown>>>>): string {
  if (!Object.keys(overrides).length) return yaml;
  const doc = parseYaml(yaml) as { nodes?: Obj[] };
  for (const node of doc.nodes ?? []) {
    const extra = overrides[String(node[nodeKey(format)])];
    const key = withKey(format);
    if (extra) node[key] = { ...(isObj(node[key]) ? node[key] as Obj : {}), ...extra };
  }
  return stringifyYaml(doc);
}

function nodeWith(yaml: string, format: PlayGraph['format'], nodeId: string): Obj {
  const node = ((parseYaml(yaml) as { nodes?: Obj[] }).nodes ?? []).find(n => n[nodeKey(format)] === nodeId);
  const value = node?.[withKey(format)];
  return isObj(value) ? { ...value } : {};
}

/** Shortest declared route entry → target (outcome per hop) — the stubbed prefix of a partial Play. */
function routeTo(graph: PlayGraph, target: string): Array<{ node: string; outcome: string }> | undefined {
  if (graph.entry === target) return [];
  const prev = new Map<string, { node: string; outcome: string }>();
  const queue = [graph.entry];
  const seen = new Set([graph.entry]);
  while (queue.length) {
    const node = queue.shift()!;
    for (const { outcome, to } of graph.exits(node)) {
      if (seen.has(to)) continue;
      seen.add(to);
      prev.set(to, { node, outcome });
      if (to === target) {
        const route: Array<{ node: string; outcome: string }> = [];
        for (let at = target; prev.has(at); at = prev.get(at)!.node) route.unshift(prev.get(at)!);
        return route;
      }
      queue.push(to);
    }
  }
  return undefined;
}

/** The IR recipes sidecar for a sim Play: the given recipes (their definitions resolve as declared — only execution is the
 *  sim runBash) ⊕ a placeholder for every `cmd:<name>` the graph names but the sidecar lacks. A missing name is reported
 *  back (`missing`) so the Play shows it: live would refuse that node, and sim must not hide it. */
function simRecipes(template: GraphTemplateSpec, given: string | undefined): { text: string; missing: Array<{ node: string; recipe: string }> } {
  let recipes: Obj = {};
  if (given !== undefined) {
    const parsed: unknown = parseYaml(given);
    if (parsed !== null && parsed !== undefined && !isObj(parsed)) throw new Error('recipes sidecar must be a YAML map of name → { command }');
    if (isObj(parsed)) recipes = { ...parsed };
  }
  const declared = new Set(Object.keys(recipes));
  const missing: Array<{ node: string; recipe: string }> = [];
  for (const node of template.nodes) {
    if (!node.recipe.startsWith('cmd:')) continue;
    const name = node.recipe.slice('cmd:'.length);
    if (declared.has(name)) continue;
    recipes[name] ??= { command: `sim:${name}` };
    missing.push({ node: node.nodeId, recipe: name });
  }
  return { text: Object.keys(recipes).length ? stringifyYaml(recipes) : '{}\n', missing };
}

/** A stubbed upstream answer carries every `$<node>.result.<field>` the graph reads downstream (each a visible stub text). */
function stubbedResult(yaml: string, node: string): Obj {
  const escaped = node.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fields = new Set([...yaml.matchAll(new RegExp(`\\$${escaped}\\.result\\.([A-Za-z0-9_-]+)`, 'g'))].map(m => m[1]!));
  return { stub: true, text: `(stub) ${node}`, ...Object.fromEntries([...fields].map(f => [f, `(stub) ${node}.${f}`])) };
}

type RunRecord = GraphRunState['nodes'][number];

function namedOutcome(record: RunRecord): string {
  const raw = record.output;
  let obj: unknown = raw;
  if (typeof raw === 'string') { try { obj = JSON.parse(raw); } catch { obj = undefined; } }
  return isObj(obj) && typeof obj.outcome === 'string' ? obj.outcome : record.ok ? 'ok' : 'fail';
}

function stepsOf(records: readonly RunRecord[], startIdx: number, priorPath: readonly string[], times: readonly string[], seq0: number, fallbackTs: string): RunStep[] {
  const steps: RunStep[] = [];
  let seq = seq0;
  const visits = new Map<string, number>();
  for (const id of priorPath) visits.set(id, (visits.get(id) ?? 0) + 1);
  for (let i = 0; i < startIdx; i++) visits.set(records[i]!.nodeId, (visits.get(records[i]!.nodeId) ?? 0) + 1);
  for (let i = startIdx, k = 0; i < records.length; i++, k++) {
    const r = records[i]!;
    const ts = times[k] ?? fallbackTs;
    const visit = (visits.get(r.nodeId) ?? 0) + 1;
    visits.set(r.nodeId, visit);
    const outcome = namedOutcome(r);
    steps.push({ seq: ++seq, ts, type: 'node-enter', node: r.nodeId, visit });
    steps.push({ seq: ++seq, ts, type: 'node-exit', node: r.nodeId, outcome });
    const next = records[i + 1];
    if (next) steps.push({ seq: ++seq, ts, type: 'edge-taken', from: r.nodeId, to: next.nodeId, via: outcome });
  }
  return steps;
}

function playStatus(state: GraphRunState, paused: boolean): PlayResult['status'] {
  if (paused) return 'paused';
  if (state.status === 'done') return 'done';
  if (state.status === 'awaiting-approval' || state.reason === 'needs-human') return 'needs-human';
  if (state.status === 'paused') return 'paused';
  return 'failed';
}

export function isOperationsWeave(yaml: string): boolean {
  if (shippedText(yaml, join(defaultGraphsDir(), 'ops'))) return true;
  try {
    const raw = parseYaml(yaml) as Obj | null;
    if (!isObj(raw)) return false;
    if (isObj(raw.ops)) return true;
    if (isObj(raw.graph) && raw.graph.layer === 'ops') return true;
    if (isObj(raw.loop) && raw.loop.root !== 'workflow') return true;
  } catch { /* invalid yaml is handled by loadPlayGraph */ }
  return false;
}

/** ▶ Play. Every refusal returns before a run starts. */
export async function playWeave(input: PlayWeaveInput): Promise<PlayWeaveOutcome> {
  return runWeavePlay(input);
}

/** The runner supplies its private Play-only entry; callers cannot grant this implementation one. */
export async function playWeaveWithRunner(input: PlayWeaveInput, runGraph: (path: string, options: GraphRunOptions) => Promise<GraphRunState>): Promise<PlayWeaveOutcome> {
  const policy = input.policy ?? loadWeavePlayPolicy();
  const universe = input.universe ?? 'sim';
  if (!policy.universes.includes(universe) || universe !== 'sim')
    return { ok: false, error: `universe-refused: Play runs only in the sim universe in M0 (asked ${universe})` };
  const prior = input.continuePlayId ? readRecord(input.root, input.continuePlayId) : undefined;
  if (input.continuePlayId && !prior) return { ok: false, error: `play-not-found: ${input.continuePlayId}` };
  if (prior && prior.result.status !== 'paused' && prior.result.status !== 'needs-human') return { ok: false, error: `play-not-paused: ${input.continuePlayId} is ${prior.result.status}` };
  if (input.override && !prior) return { ok: false, error: 'override-needs-continue: a live edit continues a paused Play (continuePlayId)' };
  if (prior && input.from) return { ok: false, error: 'continue-with-from: a continued Play resumes at its paused node' };

  const yaml = input.yaml;
  let graph: PlayGraph;
  try { graph = loadPlayGraph(yaml); }
  catch (error) { return { ok: false, error: 'graph-invalid', lines: error instanceof PlayGraphError ? error.lines : [String(error)] }; }
  const { template, graphId, nodeIds, terminals, format } = graph;
  if (input.chaosCards !== undefined) {
    try { validateChaosCards(nodeIds, input.chaosCards, loadChaosCatalog()); }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  }
  // IR sidecar: read before anything is written, so a broken one is a refusal with no state change.
  let recipesText: string | undefined;
  const recipeWarnings: PlayOutput[] = [];
  if (format === 'ir') {
    try {
      const sidecar = simRecipes(template, input.recipes);
      recipesText = sidecar.text;
      for (const { node, recipe } of sidecar.missing) recipeWarnings.push({ kind: 'json', node, contract: `cmd:${recipe}`,
        title: `recipe 미선언: ${recipe} (sim 스텁 · live 에선 거부됨) · undeclared recipe (sim stub · refused live)`,
        body: JSON.stringify({ warning: 'undeclared-recipe', node, recipe }) });
    }
    catch (error) { return { ok: false, error: 'recipes-invalid', lines: [error instanceof Error ? error.message : String(error)] }; }
  }
  for (const [what, id] of [['from', input.from], ['stopBefore', input.stopBefore], ['override.node', input.override?.node]] as const) {
    if (id !== undefined && !nodeIds.has(id) && !(what === 'stopBefore' && terminals.includes(id))) return { ok: false, error: `unknown-node: ${what} ${id} is not a node of ${graphId}` };
  }
  if (input.override && prior && input.override.node !== prior.result.pausedAt)
    return { ok: false, error: `override-not-paused-node: the Play is paused before ${prior.result.pausedAt}, not ${input.override.node}` };
  const graphHash = sha256(yaml);
  if (prior && prior.result.graphHash !== graphHash) return { ok: false, error: 'graph-changed: the paused Play was started on another version of this graph' };

  let set: PlayAssumptionSet;
  try {
    set = prior?.setUsed ?? input.setOverride ?? pickSet(mergeAssumptions(input.stored, input.assumptions), input.set, policy.sim.defaultSet);
  } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }

  // A partial Play's upstream comes from a recorded Play (same graph) or from the set's stubs (a declared route).
  let recorded: PlayRecord | undefined;
  if (input.from && input.recordedPlayId) {
    recorded = readRecord(input.root, input.recordedPlayId);
    if (!recorded) return { ok: false, error: `play-not-found: ${input.recordedPlayId}` };
    if (recorded.result.graphId !== graphId || recorded.result.graphHash !== sha256(yaml))
      return { ok: false, error: `recording-graph-changed: recorded play is for another graph/version (${input.recordedPlayId}) — its outputs cannot seed this one` };
  }
  if (input.from && input.from === graph.entry) return { ok: false, error: `from-is-entry: ${input.from} is the entry — play the whole weave instead` };

  const playId = prior ? input.continuePlayId! : input.playId ?? `play-${randomUUID()}`;
  if (!PLAY_ID.test(playId)) return { ok: false, error: `invalid play id: ${playId}` };
  const dir = playDir(input.root, playId);
  const stateRoot = join(dir, 'state');
  let approvalState: GraphRunState | undefined;
  let approvalClaim: string | undefined;
  let claimUsedError = 'approval-already-used';
  if (prior?.result.status === 'needs-human') {
    if (input.override) return { ok: false, error: 'override-needs-breakpoint: approve before editing a paused node' };
    const statePath = join(stateRoot, 'graph-runs', prior.runGraphId, `${prior.result.runId}.json`);
    try {
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState;
      if (saved.graphId !== prior.runGraphId || saved.runId !== prior.result.runId || saved.statePath !== statePath ||
          saved.status !== 'awaiting-approval' || !saved.pending || saved.path.at(-1) !== saved.pending.nodeId)
        return { ok: false, error: 'approval-run-node-visit-mismatch' };
      approvalClaim = `${statePath}.${saved.path.length}.play-consumed`;
      if (existsSync(approvalClaim)) return { ok: false, error: 'approval-already-used' };
      const missing = `approval-decision-missing: run=${saved.runId} node=${saved.pending.nodeId} visit=${saved.path.filter(node => node === saved.pending!.nodeId).length}`;
      if (!existsSync(approvalDecisionPath(saved))) return { ok: false, error: missing };
      const validated = applyRecordedDecision(saved);
      if (!validated.pending?.decision) return { ok: false, error: missing };
      if (validated.pending.decision !== 'approved') return { ok: false, error: 'approval-rejected' };
      const decidedAt = Date.parse(validated.pending.decidedAt ?? '');
      const age = Date.now() - decidedAt;
      if (!Number.isFinite(decidedAt) || age < 0 || age >= loadGraphApprovalA3Policy().staleApprovalMs)
        return { ok: false, error: 'approval-expired' };
      approvalState = validated;
    } catch (error) {
      return { ok: false, error: `approval-invalid: ${error instanceof Error ? error.message : String(error)}` };
    }
  } else if (prior?.result.status === 'paused') {
    const statePath = join(stateRoot, 'graph-runs', prior.runGraphId, `${prior.result.runId}.json`);
    try {
      const saved = JSON.parse(readFileSync(statePath, 'utf8')) as GraphRunState;
      if (saved.path.some((_, index) => existsSync(`${statePath}.${index + 1}.decision.json`))) {
        approvalClaim = `${statePath}.play-continued`;
        claimUsedError = 'play-already-continuing';
      }
    } catch (error) {
      return { ok: false, error: `play-state-invalid: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  // clock absent = the policy's fixed time (two Plays → the same hash) · `now` only when the set says so (kept in receipt.json).
  const clockStart = prior ? new Date(prior.clockMs).toISOString() : set.clock === 'now' ? new Date().toISOString() : set.clock ?? policy.sim.defaultClock;
  const clock = createFakeClock(clockStart);
  const contracts = template.nodes.map(n => (n as { requires?: string }).requires).filter((c): c is string => typeof c === 'string');
  const baseYaml = prior ? readFileSync(prior.graphFile, 'utf8') : withOverrides(yaml, format, set.vars ?? {});
  const runYaml = input.override
    ? withOverrides(baseYaml, format, { [input.override.node]: input.override.with }) : baseYaml;
  let world: SimWorld;
  const requireStandIns = input.requireStandIns ?? isOperationsWeave(yaml);
  let missingStandIn: { nodeId: string; kind: 'capability' | 'handler' | 'bash' | 'tool'; key: string } | undefined;
  const controller = new AbortController();
  try {
    const devices = new Map<string, string>();
    const podNodes = new Set<string>();
    if (set.grid !== undefined) {
      const doc = parseYaml(runYaml) as { nodes?: Obj[] };
      for (const node of doc.nodes ?? []) {
        const values = node[withKey(format)];
        const id = String(node[nodeKey(format)]);
        if (isObj(values) && typeof values.device === 'string') devices.set(id, values.device);
        const computer = format === 'v2' ? node.computer : isObj(values) ? values.computer : undefined;
        if (computer === MANAGED_POD || (isObj(computer) && computer.kind === MANAGED_POD)) podNodes.add(id);
      }
      if (!Object.keys(set.grid).length && devices.size) {
        const [node, name] = devices.entries().next().value!;
        throw new Error(`unknown-grid-device: ${node} requests ${name.replace(/\s+/g, ' ')}`);
      }
    }
    world = createSimWorld({ set, policy, clock, contracts, stateRoot, devices, podNodes, priorGrid: prior?.result.grid,
      requireStandIns,
      onMissingStandIn: (info) => { missingStandIn ??= info; if (!controller.signal.aborted) controller.abort(); },
      ...(input.cassettePath ? { cassettePath: input.cassettePath } : {}),
      ...(input.screenRecordings ? { screenRecordings: input.screenRecordings } : {}) });
  } catch (error) {
    return { ok: false, error: (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ') };
  }
  if (approvalClaim) {
    try { writeFileSync(approvalClaim, `${new Date().toISOString()}\n`, { flag: 'wx' }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, error: claimUsedError };
      return { ok: false, error: `approval-claim-failed: ${String(error)}` };
    }
  }
  mkdirSync(dir, { recursive: true });
  const by = input.by ?? 'canvas';

  // The run-local graph copy: the set's vars ⊕ (on continue) every earlier live edit ⊕ this one.
  const interventions: PlayIntervention[] = [...(prior?.result.interventions ?? [])];
  let graphFile: string;
  if (prior && input.override) {
    const before = nodeWith(baseYaml, format, input.override.node);
    const after = { ...before, ...input.override.with };
    if (!isDeepStrictEqual(before, after)) {
      const row: PlayIntervention = { seq: interventions.length + 1, node: input.override.node, by, at: clock.now().toISOString(), before, after,
        ...(input.override.why ? { why: input.override.why.slice(0, 500) } : {}) };
      interventions.push(row);
      ledgerRow(dir, { kind: 'intervention', playId, ...row });
      graphFile = join(dir, `graph.edit-${row.seq}.yaml`);
      writeFileSync(graphFile, runYaml);
    } else {
      graphFile = prior.graphFile;
    }
  } else if (prior) {
    graphFile = prior.graphFile;
  } else {
    graphFile = join(dir, 'graph.yaml');
    writeFileSync(graphFile, runYaml);
    // An IR graph reads its command sidecar beside it; in sim every command is stubbed (runBash), so names are enough.
    if (recipesText !== undefined) writeFileSync(join(dir, 'recipes.yaml'), recipesText);
    ledgerRow(dir, { kind: 'start', playId, graphId, graphHash, universe, set: set.name, at: clock.now().toISOString(),
      ...(input.from ? { from: input.from } : {}), ...(input.stopBefore ? { stopBefore: input.stopBefore } : {}) });
  }

  let paused = false;
  let topRunId: string | undefined;
  const times: string[] = [];
  const rawNodes = (parseYaml(yaml) as { nodes?: unknown[] }).nodes ?? [];
  const irreversible = new Set(rawNodes.filter(isObj).filter(n => n.irreversible === true).map(n => String(n[nodeKey(format)])));
  let stoppedAt: string | undefined;
  const stopBefore = input.stopBefore;
  const lifecycle = (e: GraphNodeLifecycleEvent): void => {
    if (e.graphId !== template.graphId && e.graphId !== graphId) return;
    if (topRunId && e.runId !== topRunId) return;
    topRunId ??= e.runId;
    if (e.phase === 'start') { world.enterNode(e.nodeId); clock.advance(policy.sim.stepMs); times.push(clock.now().toISOString()); }
    if (e.phase === 'leave' && e.nextNodeId && (e.nextNodeId === stopBefore || irreversible.has(e.nextNodeId)) && !controller.signal.aborted) { stoppedAt = e.nextNodeId; paused = true; controller.abort(); }
  };
  const runInput = set.trigger ?? {};
  // The copy lies in the folder of this Play. A graph of ours stays ours here; any other text calls what it may call live.
  const ours = shippedText(yaml);
  const base = (signal: AbortSignal): GraphRunOptions => ({
    quiet: true, routeGraphEvents: false, input: runInput, eventNow: () => clock.now(), signal, ...(ours ? { madeByUs: true as const } : { madeByOwner: true as const }),
    deps: { ...world.deps, root: stateRoot, nodeLifecycle: lifecycle },
  });

  // The runner verifies both path and bytes. Run unchanged shipped text at its verified
  // path; keep the local copy for Play's record. Edited text never inherits that trust.
  const runFile = format === 'v2' && runYaml === yaml ? shippedTextFile(yaml) ?? graphFile : graphFile;
  let state: GraphRunState;
  let startIdx = 0;
  try {
    const resumeAt = prior ? prior.result.pausedAt : input.from;
    if (approvalState) {
      startIdx = approvalState.nodes.length;
      topRunId = approvalState.runId;
      state = await runGraph(runFile, { ...base(controller.signal), resumeRunId: approvalState.runId, resumeGraphId: approvalState.graphId });
    } else if (resumeAt === undefined) {
      if (stopBefore === graph.entry || irreversible.has(graph.entry)) { stoppedAt = graph.entry; paused = true; controller.abort(); }
      state = await runGraph(runFile, base(controller.signal));
    } else {
      // Seed a saved run: a primed run (stopped before its first node) whose path is the prefix ⊕ the resume node.
      let prefix: RunRecord[];
      let before: string | undefined; // the run the prefix comes from: a person's yes in it stays theirs, it is not asked again
      if (prior) {
        before = join(stateRoot, 'graph-runs', prior.runGraphId, `${prior.result.runId}.json`);
        const saved = JSON.parse(readFileSync(before, 'utf8')) as GraphRunState;
        prefix = saved.nodes;
      } else if (recorded) {
        before = join(playDir(input.root, recorded.result.playId), 'state', 'graph-runs', recorded.runGraphId, `${recorded.result.runId}.json`);
        const saved = JSON.parse(readFileSync(before, 'utf8')) as GraphRunState;
        const at = saved.path.lastIndexOf(input.from!);
        if (at < 0) return { ok: false, error: `from-not-in-recording: ${input.from} was not reached in ${recorded.result.playId}` };
        prefix = saved.nodes.slice(0, at);
      } else {
        const route = routeTo(graph, input.from!);
        if (!route) return { ok: false, error: `from-unreachable: no declared route from ${graph.entry} to ${input.from}` };
        prefix = route.map(({ node, outcome }) => {
          const stub = set.stubs?.[node];
          return { nodeId: node, ok: true, exit: 0, executed: false,
            output: JSON.stringify({ outcome: stub?.outcome ?? outcome, result: stub && Object.hasOwn(stub, 'result') ? stub.result : stubbedResult(yaml, node) }) };
        });
      }
      const primer = new AbortController();
      primer.abort();
      const primed = await runGraph(runFile, base(primer.signal));
      const seeded = JSON.parse(readFileSync(primed.statePath, 'utf8')) as GraphRunState;
      seeded.path = [...prefix.map(r => r.nodeId), resumeAt];
      seeded.nodes = [...prefix, { nodeId: resumeAt, ok: false, exit: null, executed: false }];
      seeded.executed = seeded.nodes.filter(r => r.executed).length;
      seeded.status = 'paused';
      delete seeded.reason;
      writeFileSync(primed.statePath, JSON.stringify(seeded, null, 2));
      if (before) {
        for (let i = 0; i < prefix.length; i++) {
          const decision = `${before}.${i + 1}.decision.json`;
          if (existsSync(decision)) linkSync(decision, `${primed.statePath}.${i + 1}.decision.json`);
        }
      }
      startIdx = prefix.length;
      if ((stopBefore === resumeAt || irreversible.has(resumeAt)) && !prior) { stoppedAt = resumeAt; paused = true; controller.abort(); }
      topRunId = primed.runId;
      state = await runGraph(runFile, { ...base(controller.signal), resumeRunId: primed.runId, resumeGraphId: primed.graphId, fromNodeId: resumeAt });
    }
  } catch (error) {
    if (missingStandIn) {
      const reason = `missing-stand-in: ${missingStandIn.nodeId} (${missingStandIn.kind} ${missingStandIn.key}) has no simulation stand-in`;
      ledgerRow(dir, { kind: 'error', playId, error: reason });
      return { ok: false, error: reason };
    }
    const message = error instanceof Error ? error.message : String(error);
    ledgerRow(dir, { kind: 'error', playId, error: message });
    return { ok: false, error: `play-failed: ${message}` };
  }
  if (missingStandIn) {
    const reason = `missing-stand-in: ${missingStandIn.nodeId} (${missingStandIn.kind} ${missingStandIn.key}) has no simulation stand-in`;
    ledgerRow(dir, { kind: 'error', playId, error: reason });
    return { ok: false, error: reason };
  }

  const status = playStatus(state, paused);
  const priorSteps = prior?.result.steps ?? [];
  const seq0 = priorSteps.length ? priorSteps[priorSteps.length - 1]!.seq : 0;
  const steps = [...priorSteps, ...stepsOf(state.nodes, startIdx, [], times, seq0, clock.now().toISOString())];
  const lastNode = state.path.at(-1) ?? null;
  const pausedAt = status === 'paused' ? (stoppedAt ?? stopBefore ?? undefined) : undefined;
  const grid = world.grid?.snapshot();
  let chaos: PlayResult['chaos'];
  if (input.chaosCards) {
    try {
      const yard = await injectPlayChaos({ yaml, root: input.root, cards: input.chaosCards });
      chaos = { cards: yard.results.map(({ node, drill }) => ({ node, monkey: drill.monkey, drill: drill.drill, verdict: drill.verdict, detectedBy: drill.detectedBy, healedBy: drill.healedBy, mttrMin: drill.mttrMin })),
        selfHealPct: yard.report.selfHealPct };
    } catch (error) {
      ledgerRow(dir, { kind: 'error', playId, error: String(error) });
      return { ok: false, error: 'play-failed: chaos drill failed' };
    }
  }
  const unasked = lintWeaveHumanDoors(runYaml);
  const advice = unasked.length ? `Before a real run, these steps need a person's approval on every path: ${unasked.map(issue => issue.path.replace(/^nodes\./u, '')).join(', ')}` : undefined;
  const result: PlayResult = {
    ...(chaos ? { chaos } : {}),
    ...(advice ? { advice } : {}),
    playId, runId: state.runId, graphId, graphHash, universe: universe as PlayUniverse, set: set.name, status,
    ...(pausedAt ? { pausedAt, pausedWith: nodeWith(readFileSync(graphFile, 'utf8'), format, pausedAt) } : {}),
    ...(input.from ? { from: input.from } : prior?.result.from ? { from: prior.result.from } : {}),
    steps,
    outputs: [...(prior?.result.outputs ?? []), ...(prior ? [] : recipeWarnings), ...world.outputs,
      ...(prior || world.outputs.some(output => output.contract === SCREEN_ACTION_CONTRACT) ? [] : screenPreviewOutput(graph.entry, input.screenPreview))],
    interventions,
    costUsd: grid?.costUsd ?? 0,
    ...(grid ? { grid } : {}),
    llmCalls: { replayed: (prior?.result.llmCalls.replayed ?? 0) + world.llm.replayed, stubbed: (prior?.result.llmCalls.stubbed ?? 0) + world.llm.stubbed, live: 0 },
  };
  const record: PlayRecord = { result, graphFile, setUsed: set, clockMs: clock.nowMs(), runGraphId: state.graphId };
  writeFileSync(join(dir, 'play.json'), JSON.stringify(record, null, 2));
  // The Play receipt: everything needed to reproduce it (a `clock: now` set is replayed at this recorded start time).
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ schema: 'weave-play-receipt@1', playId, graphId, graphHash,
    setName: set.name, setHash: sha256(JSON.stringify(set)), seed: set.seed ?? policy.sim.defaultSeed,
    clockStart: prior ? (readReceipt(dir)?.clockStart ?? clockStart) : clockStart, status, path: state.path,
    ...(grid ? { grid } : {}), outputsHash: sha256(JSON.stringify(result.outputs)) }, null, 2));
  ledgerRow(dir, { kind: 'result', playId, status, ...(pausedAt ? { pausedAt } : {}), path: state.path, outputs: world.outputs.length, at: clock.now().toISOString() });

  const visits: Record<string, number> = {};
  for (const id of state.path) visits[id] = (visits[id] ?? 0) + 1;
  const visitCaps: Record<string, number> = {};
  for (const node of template.nodes) visitCaps[node.nodeId] = node.maxVisits;
  return { ok: true, play: result, detail: { calls: world.calls, visits, visitCaps, terminals, lastNode, stubbedHandlers: [...world.stubbedHandlers], screenInputs: world.screenInputs() } };
}

/** Compare two actual Plays through the SimKit A/B graph, using identical seeds and edge counts. */
export async function comparePlayWeaves(input: {
  readonly root: string;
  readonly a: { readonly yaml: string; readonly set: PlayAssumptionSet; readonly recipes?: string };
  readonly b: { readonly yaml: string; readonly set: PlayAssumptionSet; readonly recipes?: string };
  readonly seeds: readonly number[];
  readonly edgeCount: number;
}) {
  const policy = loadWeavePlayPolicy();
  if (!input.seeds.length || new Set(input.seeds).size !== input.seeds.length ||
      input.seeds.some(seed => !Number.isSafeInteger(seed) || seed < 0)) throw new Error('invalid A/B seeds');
  if (!Number.isSafeInteger(input.edgeCount) || input.edgeCount < 0 || input.edgeCount > policy.edges.maxCount)
    throw new Error('invalid A/B edge count');
  for (const side of [input.a, input.b]) {
    loadPlayGraph(side.yaml);
    if (side.set.clock === 'now') throw new Error('A/B requires a fixed clock');
  }
  const { runEdgeScenarios } = await import('./edges.js');
  const { runSimKitAb } = await import('../../ux-sim/simkit/ab.js');
  type SimKitReceipt = import('../../ux-sim/simkit/receipt.js').SimKitReceipt;
  type SimKitRunRow = import('../../ux-sim/simkit/receipt.js').SimKitRunRow;
  const runSide = async (which: 'a' | 'b'): Promise<SimKitReceipt> => {
    const side = input[which];
    const rows: SimKitRunRow[] = [];
    const add = (scene: string, seed: number, play: PlayResult, pass: boolean, lastNode: string | null) => {
      const dir = playDir(input.root, play.playId);
      const record = JSON.parse(readFileSync(join(dir, 'play.json'), 'utf8')) as PlayRecord;
      const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')) as { clockStart: string };
      const timeMs = record.clockMs - Date.parse(receipt.clockStart);
      if (!Number.isFinite(timeMs) || timeMs < 0 || !Number.isFinite(play.costUsd)) throw new Error('invalid Play measurements');
      const ok = pass && play.status === 'done' && lastNode !== 'failed';
      rows.push({ seed, scene, runId: '', summaryPath: '', status: ok ? 'pass' : 'fail', ok,
        verdicts: {}, firstDiff: null, wallMs: 0, metrics: { timeMs, costUsd: play.costUsd, hints: play.status === 'needs-human' ? 1 : 0 }, published: null });
    };
    for (const seed of input.seeds) {
      const set = { ...side.set, seed };
      const out = await playWeave({ yaml: side.yaml, root: input.root, setOverride: set, recipes: side.recipes });
      if (!out.ok) throw new Error(`A/B Play ${which}: ${out.error}`);
      add('play', seed, out.play, true, out.detail.lastNode);
      if (input.edgeCount) {
        const lastNodes = new Map<string, string | null>();
        const edges = await runEdgeScenarios({ yaml: side.yaml, root: input.root, set, seed, count: input.edgeCount, recipes: side.recipes,
          onPlayed: (scenario, detail) => lastNodes.set(scenario.id, detail.lastNode) });
        for (const [index, row] of edges.rows.entries()) {
          if (row.error) throw new Error(`A/B edge ${which}: ${row.error}`);
          const play = readPlay(input.root, row.playId);
          if (!play) throw new Error(`A/B edge ${which}: missing Play`);
          add(`edge-${index + 1}`, seed, play, row.pass, lastNodes.get(row.id) ?? null);
        }
      }
    }
    const totals = { runs: rows.length, pass: rows.filter(row => row.ok).length, xfail: 0,
      failures: rows.filter(row => !row.ok).length, wallMs: 0,
      metrics: { timeMs: rows.reduce((n, row) => n + row.metrics.timeMs!, 0), costUsd: rows.reduce((n, row) => n + row.metrics.costUsd!, 0) } };
    return { schema: 'simkit-receipt@1', ref: which, world: 'weave-play', scenes: [...new Set(rows.map(row => row.scene))],
      seeds: input.seeds, engine: 'play', sandbox: 'inline', sourceHead: null, pr: null, cell: null, runs: rows, totals,
      verdict: totals.failures ? 'red' : 'green', why: [], events: [], digest: sha256(JSON.stringify({ rows, totals })), e4: null };
  };
  const { receipt } = await runSimKitAb({ pack: 'weave-play', a: { ref: input.root }, b: { ref: input.root },
    seeds: input.seeds, engine: 'both', parent: input.root,
    git: () => ({ status: 1, stdout: '', stderr: '' }), runSide });
  if (receipt.verdict === 'error' || !receipt.axes || !receipt.decision) throw new Error(`A/B failed: ${receipt.a.error ?? receipt.b.error ?? receipt.graphStatus}`);
  // Eliminate host paths, random run IDs and wall time; the measured rows and decision remain intact.
  const stableSide = (which: 'a' | 'b') => ({ graphHash: sha256(input[which].yaml), set: input[which].set,
    receipt: receipt[which].receipt });
  // Hash-tie contract: identical graph hash ⇒ a pure set comparison (the same graph bytes ran on both sides).
  const sameGraph = sha256(input.a.yaml) === sha256(input.b.yaml);
  const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([x], [y]) => x < y ? -1 : 1).map(([k, x]) => [k, canon(x)])) : v;
  const sameSet = JSON.stringify(canon(input.a.set)) === JSON.stringify(canon(input.b.set));
  const comparison = { kind: sameGraph ? (sameSet ? 'identical' : 'set') : (sameSet ? 'graph' : 'graph+set') as 'identical' | 'set' | 'graph' | 'graph+set',
    sameGraphHash: sameGraph, sameSet,
    why: sameGraph ? (sameSet ? 'same graph hash and same set: the sides are identical, so the verdict must be tie' : 'same graph hash: only the assumption sets differ')
      : sameSet ? 'graph hashes differ and the assumption sets are the same: this is a graph comparison'
        : 'graph hashes and assumption sets differ: the verdict may mix graph and set effects' };
  if (comparison.kind === 'identical' && receipt.verdict !== 'tie') throw new Error(`A/B identical sides must tie, got ${receipt.verdict}`);
  const stable = { schema: 'simkit-ab@1' as const, pack: 'weave-play', seeds: [...input.seeds], edgeCount: input.edgeCount, comparison,
    a: stableSide('a'), b: stableSide('b'), axes: receipt.axes, decision: receipt.decision, verdict: receipt.verdict };
  return { ...stable, digest: sha256(JSON.stringify(stable)) };
}

function validateChaosCards(nodes: ReadonlySet<string>, cards: readonly ChaosCard[], catalog: ReturnType<typeof loadChaosCatalog>) {
  if (!Array.isArray(cards) || !cards.length) throw new Error('Expected a non-empty chaos card list');
  for (const card of cards) {
    if (!isObj(card) || typeof card.node !== 'string' || typeof card.monkey !== 'string') throw new Error('Invalid chaos card');
    if (!nodes.has(card.node)) throw new Error(`unknown weave node ${card.node}`);
    const monkey = catalog.monkeys.find(m => m.id === card.monkey);
    if (!monkey || !monkey.universes.includes('sim')) throw new Error(`unknown sim monkey ${card.monkey}`);
  }
}

/** Validate the entire batch before running disposable sim drills. Only the training ledger persists. */
export async function injectPlayChaos(input: {
  readonly yaml: string; readonly root: string; readonly cards: readonly ChaosCard[];
}) {
  const { nodeIds } = loadPlayGraph(input.yaml);
  const catalog = loadChaosCatalog();
  validateChaosCards(nodeIds, input.cards, catalog);
  const results = [];
  for (const card of input.cards) {
    const state = mkdtempSync(join(tmpdir(), 'weave-chaos-'));
    try {
      results.push({ node: card.node, drill: await runDrill(catalog, card.monkey,
        { universe: 'sim', root: state, ledgerRoot: input.root, weaveNode: card.node, now: new Date() }) });
    } finally { rmSync(state, { recursive: true, force: true }); }
  }
  return { results, report: chaosReport(readDrillLedger(drillLedgerPath(input.root, catalog)), 0) };
}
