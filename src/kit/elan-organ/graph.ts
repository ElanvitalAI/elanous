// kit/elan-organ/graph — an organ's work runs on the graph runner v2 (대표 12-03 21:11 «엘란 안에 그래프 노드 · TA 그래프 러너를
// 안에서 내장 · 외부 감독도 지정 · 런닥터·부검 등 ARG 도»).
//
// S: slice 1 walked the verbs with its own step loop (facts.stages) — a second engine next to the graph runner.
// C: the runner already has subgraph units (the verb catalog #42287 · autopsy@1 #42289), a graph `supervisors:` declaration
//    (self-implement/graph-yaml.ts GraphSupervisorSpec) and a run-time edit port (subscription dispatch → appendGraph, recorded
//    in the run ledger as `subscriptionGraphAppends` with its reason). Nothing tied an organ's work to them.
// Q: how does one task Elan's work become a runGraph graph whose failures are classified by autopsy@1 and repaired by a
//    supervisor that adapts the graph — within bounds the YAML declares — without new engine code?
// A: `compileOrganGraph` turns organ.yaml `verbs:` ⊕ `supervisor:` ⊕ the shared work frame (graphs/loop-agents/_organs/
//    work-frame.yaml: node names · terminals · routes) into one graph YAML: verb X = `kind: subgraph · call:` (catalog); its
//    success exit goes to the next verb and every other exit to `X-autopsy` (the autopsy unit) → `X-supervise` (emits the
//    repair event) → back to X. X subscribes to that event (action wake), so the supervisor's dispatch appends a recovery node
//    before X runs again (appendGraph · returnTo X · failureTo the blocked terminal). The graph carries `supervisors:
//    [{ ref: loop:<supervisor>@1, role: primary, scope: run, authority, requires: [elanous.dev/arg] }]` and every edit passes the
//    release ARG tick's authorization rule (primary · run · elanous.dev/arg · authority holds the operation) plus the organ's
//    bounds (max edits per run · allowed node kinds). `runOrganWork` runs it.
//
// 세 얼굴: 관측 = the run ledger (`<root>/graph-runs/organ-<id>/<runId>.json` · path · subscriptionGraphAppends) ⊕ the returned
//          edits / 판단 근거 = the autopsy route (graphs/policies/failure-route.yaml) ⊕ organ.yaml `supervisor.arg` / 수복과
//          인계 = a recovery node inserted by the supervisor (an external Elan, or the captain when it is down — recorded) ·
//          edit budget out → the blocked terminal (the organ tick writes a missing-organ row).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { VerbCatalog } from '../../graph-runner/verb-catalog.js';
import { resolveVerb } from '../../graph-runner/verb-catalog.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import type { GraphRunOptions } from '../../graph-runner/runner-types.js';
import type { OrganSpec } from './spec.js';
import { argAuthorizes } from '../../graph-runner/arg-authority.js';

export const organGraphId = (organ: string): string => `organ-${organ}`;
/** The supervisor's loop ref in the graph `supervisors:` list (the captain is the organ's own). */
export const supervisorLoopRef = (spec: OrganSpec, acting: string): `loop:${string}@${number}` =>
  `loop:${acting === 'captain' ? `${spec.id}-captain` : acting}@1`;

/** graphs/loop-agents/_organs/work-frame.yaml — node names, terminals and routes of every organ work graph. */
export interface WorkFrame {
  readonly repairEvent: string;
  readonly successExits: readonly string[];
  readonly autopsyCall: string;
  readonly autopsyContract: { readonly inputs: readonly string[]; readonly outputs: readonly string[] };
  /** inner step budget per subgraph call (`default` for the rest). */
  readonly innerSteps: Readonly<Record<string, number>>;
  readonly superviseRecipe: string;
  readonly noteRecipe: string;
  readonly resumeRecipe: string;
  readonly recoverRecipe: string;
  readonly doneTerminal: string;
  readonly blockedTerminal: string;
  readonly terminals: readonly { readonly node_id: string; readonly kind: string; readonly status: 'done' | 'failed' }[];
  readonly autopsyRoutes: Readonly<Record<string, string>>;
  readonly superviseRoutes: Readonly<Record<string, string>>;
}
const REPO = resolve(import.meta.dir, '..', '..', '..');
export const workFramePath = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_organs', 'work-frame.yaml');

export function parseWorkFrame(text: string): { frame: WorkFrame | null; errors: string[] } {
  const errors: string[] = [];
  let d: Record<string, unknown>;
  try { d = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch (e) { return { frame: null, errors: [`yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  const str = (k: string): string => { const v = d[k]; if (typeof v === 'string' && v) return v; errors.push(`${k}: required text`); return ''; };
  const map = (k: string): Record<string, string> => {
    const v = d[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'string')) return v as Record<string, string>;
    errors.push(`${k}: map of words`); return {};
  };
  const terminals = (Array.isArray(d.terminals) ? d.terminals : []).filter((t): t is { node_id: string; kind: string; status: 'done' | 'failed' } =>
    !!t && typeof t === 'object' && typeof (t as { node_id?: unknown }).node_id === 'string' && typeof (t as { kind?: unknown }).kind === 'string'
    && ['done', 'failed'].includes((t as { status?: string }).status ?? ''));
  if (!terminals.length || terminals.length !== (Array.isArray(d.terminals) ? d.terminals.length : 0)) errors.push('terminals: list of { node_id, kind, status: done|failed }');
  const successExits = (Array.isArray(d.success_exits) ? d.success_exits : []).filter((x): x is string => typeof x === 'string');
  if (!successExits.length) errors.push('success_exits: list');
  const ac = d.autopsy_contract as { inputs?: unknown; outputs?: unknown } | undefined;
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const autopsyContract = { inputs: strs(ac?.inputs), outputs: strs(ac?.outputs) };
  if (!autopsyContract.inputs.length || !autopsyContract.outputs.length) errors.push('autopsy_contract: { inputs, outputs }');
  const innerSteps = (d.inner_steps && typeof d.inner_steps === 'object' && !Array.isArray(d.inner_steps) ? d.inner_steps : {}) as Record<string, number>;
  if (!Number.isSafeInteger(innerSteps.default) || innerSteps.default! < 1 || Object.values(innerSteps).some(n => !Number.isSafeInteger(n) || n < 1)) errors.push('inner_steps: { default: n ≥ 1, <call>: n ≥ 1 }');
  const frame: WorkFrame = {
    repairEvent: str('repair_event'), successExits, autopsyCall: str('autopsy_call'), autopsyContract, innerSteps, superviseRecipe: str('supervise_recipe'), noteRecipe: str('note_recipe'), resumeRecipe: str('resume_recipe'),
    recoverRecipe: str('recover_recipe'), doneTerminal: str('done_terminal'), blockedTerminal: str('blocked_terminal'), terminals,
    autopsyRoutes: map('autopsy_routes'), superviseRoutes: map('supervise_routes'),
  };
  for (const t of [frame.doneTerminal, frame.blockedTerminal]) if (t && !terminals.some(x => x.node_id === t)) errors.push(`${t}: not a declared terminal`);
  return errors.length ? { frame: null, errors } : { frame, errors };
}
export const loadWorkFrame = (repo = REPO): { frame: WorkFrame | null; errors: string[] } =>
  existsSync(workFramePath(repo)) ? parseWorkFrame(readFileSync(workFramePath(repo), 'utf8')) : { frame: null, errors: [`no work frame at ${workFramePath(repo)}`] };

export interface CompiledOrganGraph {
  readonly graphId: string;
  readonly yaml: string;
  readonly verbNodes: readonly string[];
  readonly errors: readonly string[];
}

/** organ.yaml ⊕ the work frame → one graph YAML (pure: the catalog and the frame are arguments). */
export function compileOrganGraph(spec: OrganSpec, catalog: VerbCatalog | null, frame: WorkFrame, acting: string = spec.supervisor.ref): CompiledOrganGraph {
  const errors: string[] = [];
  const visits = spec.supervisor.arg.maxEdits + 1;
  const steps = spec.verbs.map(v => {
    const e = catalog ? resolveVerb(catalog, v.verb) : null;
    if (!e || !v.call) { errors.push(`verb ${v.verb}: no catalog entry`); return null; }
    const env = v.call === e.call ? e : e.variants.find(x => x.call === v.call);
    if (!env) { errors.push(`verb ${v.verb}: variant ${v.call} not in the catalog`); return null; }
    return { id: v.verb, call: v.call, exits: env.exits, inputs: env.inputs, outputs: env.outputs };
  }).filter((x): x is { id: string; call: string; exits: readonly string[]; inputs: readonly string[]; outputs: readonly string[] } => x !== null);
  const inner = (call: string): number => frame.innerSteps[call] ?? frame.innerSteps.default!;
  const nodes: Record<string, unknown>[] = []; const edges: Record<string, unknown>[] = [];
  steps.forEach((s, i) => {
    const next = steps[i + 1]?.id ?? frame.doneTerminal;
    const word = (w: string): string => (w === 'supervise' ? `${s.id}-supervise` : w === 'resume' ? `${s.id}-resume` : w === 'retry' ? s.id : w === 'next' ? next : w);
    nodes.push({ node_id: s.id, kind: 'subgraph', recipe: 'none', call: s.call, max_visits: visits, budget: { inner_steps: inner(s.call) },
      contract: { inputs: [...s.inputs], tools: 'none', outputs: [...s.outputs] } });
    // the repair event's subscriber: the supervisor's appended recovery node runs on its wake, then the verb runs again
    nodes.push({ node_id: `${s.id}-resume`, kind: 'agent', recipe: frame.resumeRecipe, max_visits: visits,
      subscribes: [{ event: frame.repairEvent, match: { nodeId: `${s.id}-supervise` }, action: 'wake' }] });
    nodes.push({ node_id: `${s.id}-note`, kind: 'agent', recipe: frame.noteRecipe, max_visits: visits });
    nodes.push({ node_id: `${s.id}-autopsy`, kind: 'subgraph', recipe: 'none', call: frame.autopsyCall, max_visits: visits, budget: { inner_steps: inner(frame.autopsyCall) },
      contract: { inputs: [...frame.autopsyContract.inputs], tools: 'none', outputs: [...frame.autopsyContract.outputs] } });
    nodes.push({ node_id: `${s.id}-supervise`, kind: 'agent', recipe: frame.superviseRecipe, max_visits: visits, emits: [frame.repairEvent] });
    edges.push({ from: s.id, on: 'outcome', map: Object.fromEntries(s.exits.map(x => [x, frame.successExits.includes(x) ? next : `${s.id}-note`])) });
    edges.push({ from: `${s.id}-note`, on: 'outcome', map: { ok: `${s.id}-autopsy` } });
    edges.push({ from: `${s.id}-resume`, on: 'outcome', map: { ok: s.id } });
    edges.push({ from: `${s.id}-autopsy`, on: 'outcome', map: Object.fromEntries(Object.entries(frame.autopsyRoutes).map(([k, w]) => [k, word(w)])) });
    edges.push({ from: `${s.id}-supervise`, on: 'outcome', map: Object.fromEntries(Object.entries(frame.superviseRoutes).map(([k, w]) => [k, word(w)])) });
  });
  for (const t of frame.terminals) nodes.push({ node_id: t.node_id, kind: t.kind, recipe: 'none', max_visits: 1 });
  const graphId = organGraphId(spec.id);
  const doc = {
    graph_id: graphId, version: 1, entry_node: steps[0]?.id ?? frame.doneTerminal, terminal_nodes: frame.terminals.map(t => t.node_id),
    terminal_status: Object.fromEntries(frame.terminals.map(t => [t.node_id, t.status])),
    supervisors: [{ ref: supervisorLoopRef(spec, acting), role: 'primary', scope: 'run', authority: [...spec.supervisor.arg.authority], requires: ['elanous.dev/arg'] }],
    nodes, edges,
  };
  return { graphId, yaml: stringifyYaml(doc), verbNodes: steps.map(s => s.id), errors };
}

export interface OrganEdit {
  readonly at: string;
  readonly node: string;
  readonly recoveryNode: string;
  readonly route: string;
  readonly by: string;
  readonly reason: string;
  readonly disposition: string;
}
export interface OrganWorkResult {
  readonly runId: string;
  readonly status: string;
  /** The terminal the run ended on (the frame's terminals) or the runner status. */
  readonly outcome: string;
  readonly path: readonly string[];
  /** verbs that ended on a success exit, in order. */
  readonly verbsDone: readonly string[];
  readonly edits: readonly OrganEdit[];
  readonly supervisor: { readonly declared: string; readonly acting: string; readonly fallback: string | null };
  readonly blockedWhy: string | null;
}

export interface OrganWorkInput {
  readonly spec: OrganSpec;
  readonly catalog: VerbCatalog | null;
  /** state root of this run (graph file · run ledger). */
  readonly root: string;
  readonly runId: string;
  readonly input: { readonly ask: string; readonly context: Readonly<Record<string, unknown>>; readonly prior?: Readonly<Record<string, unknown>> };
  /** Is the declared external supervisor up (its Elan is alive)? The captain is always reachable. */
  readonly supervisorUp: boolean;
  /** The verb units' own handlers (ta-remember · make-code-harness-say …) — the runner registry is replaced per run. */
  readonly handlers: InProcessHandlerRegistry;
  /** The recovery step the supervisor inserts — the run doctor's repair in live use. */
  readonly recover: InProcessHandler;
  /** Classifies a failed step for the autopsy unit (the real kit handler classify-failure in live use). */
  readonly classify: InProcessHandler;
  /** The work frame (default: the shipped graphs/loop-agents/_organs/work-frame.yaml). */
  readonly frame?: WorkFrame;
  readonly runBash?: NonNullable<GraphRunOptions['deps']>['runBash'];
  readonly now?: () => Date;
}

const handlerName = (recipe: string): string => recipe.replace(/^handler:/u, '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Depth-first search for the first string value under one of `keys` (JSON strings are opened). */
function findString(output: unknown, keys: readonly string[]): string | null {
  const seen = new Set<unknown>(); const stack = [output];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string' && v.trim().startsWith('{')) { try { stack.push(JSON.parse(v)); } catch { /* not JSON */ } continue; }
    if (!isObj(v) || seen.has(v)) continue;
    seen.add(v);
    for (const k of keys) if (typeof v[k] === 'string' && v[k]) return v[k] as string;
    stack.push(...Object.values(v));
  }
  return null;
}
/** A step output's failure class (`failureClass` · `cls`) — the autopsy's structured input. */
export const failureClassOf = (output: unknown): string | null => findString(output, ['failureClass', 'cls']);
/** The autopsy route from its node output (the `route` its classify node returned). */
export const autopsyRouteOf = (output: unknown): string | null => findString(output, ['route']);

/** Run one task Elan's work as the organ graph (runGraph · verb units · the autopsy unit · supervisor ARG). */
export async function runOrganWork(w: OrganWorkInput): Promise<OrganWorkResult> {
  const { runGraph } = await import('../../graph-runner/runner.js');
  const { createGraphEventBus } = await import('../../graph-runner/graph-events.js');
  const { parseGraphTemplateYaml } = await import('../../self-implement/graph-yaml.js');
  const now = w.now ?? (() => new Date());
  const declared = w.spec.supervisor.ref;
  const acting = declared !== 'captain' && !w.supervisorUp ? 'captain' : declared;
  const fallback = acting !== declared ? `supervisor ${declared} down → captain` : null;
  const refused = (why: string): OrganWorkResult => ({ runId: w.runId, status: 'failed', outcome: 'failed', path: [], verbsDone: [], edits: [], supervisor: { declared, acting, fallback }, blockedWhy: why });
  const loaded = w.frame ? { frame: w.frame, errors: [] as string[] } : loadWorkFrame();
  const frame = loaded.frame;
  if (!frame) return refused(`work frame refused: ${loaded.errors.join(' · ')}`);
  const compiled = compileOrganGraph(w.spec, w.catalog, frame, acting);
  if (compiled.errors.length) return refused(`organ graph refused: ${compiled.errors.join(' · ')}`);
  const dir = join(w.root, 'organ-graphs');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${compiled.graphId}.yaml`);
  writeFileSync(path, compiled.yaml);
  writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
  const sup = parseGraphTemplateYaml(compiled.yaml, path).template?.supervisors?.[0];
  const arg = w.spec.supervisor.arg;
  // the release ARG tick's rule (arg-supervisor.ts runArgSupervisorTick authorized()) ⊕ the organ's own bounds
  const authorized = (operation: string): boolean => argAuthorizes(sup, operation);
  const recoveryKind = 'agent'; // not-policy: the runner's handler-node kind (appendGraph requires an in-process handler)
  const edits: OrganEdit[] = []; let blockedWhy: string | null = null;
  const pendingRoute = new Map<string, string>();
  const block = (why: string) => { blockedWhy = why; return { ok: true, outcome: 'blocked', result: { reason: why } }; };
  const supervise: InProcessHandler = async (ctx) => {
    const node = ctx.nodeId.replace(/-supervise$/u, '');
    const route = autopsyRouteOf(ctx.outputs[`${node}-autopsy`]) ?? 'recover';
    if (!authorized('repair') || !authorized('add-node')) return block(`supervisor ${acting} lacks authority repair·add-node in the graph supervisors declaration`);
    if (!arg.allowedKinds.includes(recoveryKind)) return block(`recovery node kind ${recoveryKind} is not in supervisor.arg.allowed_kinds (${arg.allowedKinds.join(',')})`);
    if (edits.length >= arg.maxEdits) return block(`supervisor edit budget exhausted (${edits.length}/${arg.maxEdits} edits this run)`);
    pendingRoute.set(node, route);
    await ctx.emitEvent?.(frame.repairEvent, { node, route, by: acting });
    return { ok: true, outcome: 'repair', result: { node, route, by: acting } };
  };
  // X-note runs in this run (it sees X's output); the autopsy's classify node runs in the autopsy child run (it does not)
  let lastFailure: { node: string; cls: string | null } = { node: 'unknown', cls: null };
  const note: InProcessHandler = async (ctx) => {
    const node = ctx.nodeId.replace(/-note$/u, '');
    lastFailure = { node, cls: failureClassOf(ctx.outputs[node]) ?? failureClassOf(ctx.outputs) };
    return { ok: true, outcome: 'ok', result: lastFailure };
  };
  const classify: InProcessHandler = async (ctx) => {
    const env = isObj(ctx.input) ? ctx.input : {};
    const context = isObj(env.context) ? env.context : {};
    const death = { kind: 'run-died', id: w.runId, ref: `${w.spec.id}:${lastFailure.node}`, at: now().toISOString(), cls: lastFailure.cls, text: `${lastFailure.node} failed` };
    return w.classify({ ...ctx, input: { ...env, context: { ...context, death } } });
  };
  const eventBus = createGraphEventBus();
  eventBus.registerType(frame.repairEvent);
  const state = await runGraph(path, { madeByUs: true,   // compileOrganGraph wrote it: the verbs of the catalog and our autopsy, nothing the organ's file names itself
    runId: w.runId, input: { ask: w.input.ask, context: w.input.context, prior: w.input.prior ?? {} }, eventBus, quiet: true,
    deps: {
      root: w.root,
      ...(w.runBash ? { runBash: w.runBash } : {}),
      inProcessHandlers: { ...w.handlers, 'classify-failure': classify, [handlerName(frame.superviseRecipe)]: supervise, [handlerName(frame.noteRecipe)]: note, [handlerName(frame.resumeRecipe)]: async () => ({ ok: true, outcome: 'ok' }), [handlerName(frame.recoverRecipe)]: w.recover },
      dispatchGraphSubscription: async (dispatch) => {
        if (dispatch.event.type !== frame.repairEvent || !dispatch.appendGraph) return;
        const node = dispatch.nodeId.replace(/-resume$/u, '');
        const route = pendingRoute.get(node) ?? 'recover';
        const recoveryNode = `${node}-recover-${edits.length + 1}`;
        const reason = `${acting}: autopsy route ${route} on ${node} → insert ${recoveryNode} then re-run ${node}${fallback ? ` (${fallback})` : ''}`;
        const r = await dispatch.appendGraph({
          nodes: [{ nodeId: recoveryNode, kind: recoveryKind, recipe: frame.recoverRecipe, maxVisits: 1 } as never],
          edges: [{ from: recoveryNode, on: 'outcome', map: { ok: node, fail: frame.blockedTerminal, error: frame.blockedTerminal } } as never],
          entryNodeId: recoveryNode, returnTo: node, failureTo: frame.blockedTerminal, reason,
        });
        edits.push({ at: now().toISOString(), node, recoveryNode, route, by: acting, reason, disposition: r.disposition });
      },
    },
  });
  const last = state.path.at(-1) ?? '';
  const outcome = frame.terminals.some(t => t.node_id === last) ? last : state.status;
  // a verb visit succeeded when the run went on to anything but its failure note
  const verbsDone = state.path.flatMap((n, i) => (compiled.verbNodes.includes(n) && i + 1 < state.path.length && state.path[i + 1] !== `${n}-note` ? [n] : []));
  return { runId: w.runId, status: state.status, outcome, path: [...state.path], verbsDone, edits, supervisor: { declared, acting, fallback },
    blockedWhy: outcome === frame.blockedTerminal ? blockedWhy : null };
}
