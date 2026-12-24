// kit/elan-mission/harness-body — a task Elan's body for a code/dev mission IS the harness graph (ELAN-MISSION-VIA-HARNESS-GRAPH ·
// 대표 12-03 23:39 «엘란 하나만 있어도 그래프 러너를 통해서 전체 미션이 해결될 수 있는 것 아닌지»).
//
// S: the harness is one graph now (graphs/journey/ta-journey.yaml #42311 — goal authoring → plan → si-pipeline → land → derail
//    repair → remember · every failure → autopsy@1 · run-doctor the sole supervisor) and an Elan has a life (elan-life.ts).
// C: the two never met — an Elan reached the harness only by growing a child-harness organ (a second process that runs
//    `harness say`), so the Elan saw one opaque result per unit and none of the graph's autopsy routes.
// Q: how does ONE Elan carry a whole dev mission end to end, with the harness graph as its own body, under the graph's own
//    supervisor, with the world's facts coming in through receptors and nothing hinted?
// A: `runHarnessBody` runs the harness graph YAML with runGraph (no new engine). Live = the YAML as is (its subgraph units).
//    World = the same YAML with every unit node answered by the world's physics (sim · A/B) — the topology, the edges, the
//    max_visits and the real autopsy@1 unit (real classify-failure kit handler · failure-route.yaml) stay. The graph's declared
//    supervisor (run-doctor) supervises; when it is down the Elan itself acts as the captain (recorded · the graph's
//    `supervisors:` ref names it). Receptor facts ride in `context.world` (the Elan adds its own place lines) — never a person's hint.
//
// 세 얼굴: 관측 = the run ledger (`<root>/graph-runs/<graph_id>/<runId>.json`) ⊕ the returned path · autopsy routes · supervisor /
//          판단 근거 = the harness graph YAML ⊕ graphs/policies/failure-route.yaml / 수복과 인계 = autopsy → recover · re-author ·
//          derail-repair inside the graph · needs-human ends the body with the world question the Elan asks once.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { graphDocument } from '../../graph-v2/graph-document.js';
import type { InProcessHandler, InProcessHandlerRegistry } from '../../graph-runner/in-process-registry.js';
import type { GraphRunOptions } from '../../graph-runner/runner-types.js';

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const HARNESS_BODY_DEFAULT = 'graphs/journey/ta-journey.yaml';
export const harnessBodyPath = (graph: string, repo = REPO): string => (isAbsolute(graph) ? graph : join(repo, graph));
const WORLD_NODE_HANDLER = 'body-node'; // not-policy: the in-process handler name of a world-answered unit node (sim/A-B only)

/** What the world says one node visit did. `death` = the structured failure the autopsy classifies (kind ⊕ cls). */
export interface BodyNodeAnswer {
  readonly outcome: string;
  readonly summary?: string;
  readonly death?: { readonly kind: 'run-died' | 'land-refused' | 'pr-closed' | 'hand-raise'; readonly cls: string | null };
  /** Minutes of wall this visit took in the world (sim clock · A/B wall time). */
  readonly minutes?: number;
  /** Model calls this visit spent (A/B cost). */
  readonly calls?: number;
}
export type BodyWorld = (node: string, visit: number, ctx: { readonly ask: string; readonly context: Readonly<Record<string, unknown>> }) => Promise<BodyNodeAnswer> | BodyNodeAnswer;

export interface HarnessBodyInput {
  /** Repo-relative or absolute path of the harness graph (default graphs/journey/ta-journey.yaml). */
  readonly graph?: string;
  readonly root: string;
  readonly runId: string;
  readonly ask: string;
  /** Receptor facts (the world guide's answer) and the unit — the body reads places from here, never from the ask. */
  readonly context: Readonly<Record<string, unknown>>;
  /** Is the graph's declared supervisor (run-doctor) up? Down → the Elan acts as the captain. */
  readonly supervisorUp: boolean;
  /** The Elan id (the captain's loop ref when the supervisor is down). */
  readonly elan: string;
  /** Absent = live (the YAML's units as is) · present = every unit node except the autopsy is answered by the world. */
  readonly world?: BodyWorld;
  readonly handlers?: InProcessHandlerRegistry;
  readonly runBash?: NonNullable<GraphRunOptions['deps']>['runBash'];
  readonly dryRun?: boolean;
}
export interface HarnessBodyResult {
  readonly graphId: string;
  readonly runId: string;
  readonly status: string;
  /** The terminal the run ended on (done · failed · needs-human · rework) or the runner status. */
  readonly outcome: string;
  readonly ok: boolean;
  readonly path: readonly string[];
  /** Autopsy routes taken, in order («<failed node> → <route>»). */
  readonly autopsies: readonly string[];
  readonly supervisor: { readonly declared: string; readonly acting: string; readonly fallback: string | null };
  /** The last world summary (needs-human: the question) · live: the runner status line. */
  readonly summary: string;
  readonly minutes: number;
  readonly calls: number;
}

interface GraphDoc {
  graph_id: string;
  terminal_nodes: string[];
  supervisors?: { ref: string; role: string; scope?: string; authority?: string[] }[];
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const AUTOPSY_CALL = /^autopsy@\d+$/u; // not-policy: the death-classification unit keeps running for real in a world body

/** The harness graph with its unit nodes answered by the world (topology · edges · max_visits · supervisors kept). */
export function worldBodyYaml(text: string, file: string, acting: string | null): { yaml: string; graphId: string; units: string[] } {
  const doc = graphDocument(text, file) as GraphDoc;
  const units: string[] = [];
  doc.nodes = doc.nodes.map((n) => {
    if (typeof n.call !== 'string' || AUTOPSY_CALL.test(n.call)) return n;
    units.push(String(n.node_id));
    return { node_id: n.node_id, kind: 'agent', recipe: `handler:${WORLD_NODE_HANDLER}`, max_visits: n.max_visits ?? 1 };
  });
  if (acting && doc.supervisors?.length) doc.supervisors = doc.supervisors.map((s, i) => (i === 0 ? { ...s, ref: acting } : s));
  return { yaml: stringifyYaml(doc), graphId: doc.graph_id, units };
}

/** Run one harness body (one unit of a mission) — runGraph over the harness graph YAML. */
export async function runHarnessBody(w: HarnessBodyInput): Promise<HarnessBodyResult> {
  const { runGraph } = await import('../../graph-runner/runner.js');
  const { createClassifyFailureHandler } = await import('../../graph-runner/classify-failure-handler.js');
  const src = harnessBodyPath(w.graph ?? HARNESS_BODY_DEFAULT);
  const text = readFileSync(src, 'utf8');
  const doc = graphDocument(text, src) as GraphDoc;
  const declared = doc.supervisors?.[0]?.ref ?? 'none';
  const captain = `loop:${w.elan}-captain@1`;
  const acting = w.supervisorUp ? declared : captain;
  const fallback = w.supervisorUp ? null : `supervisor ${declared} down → the Elan ${w.elan} supervises as captain`;
  let path = src; let graphId = doc.graph_id;
  if (w.world || !w.supervisorUp) {
    const dir = join(w.root, 'elan-bodies');
    mkdirSync(dir, { recursive: true });
    const rewritten = w.world ? worldBodyYaml(text, src, w.supervisorUp ? null : captain)
      : { yaml: stringifyYaml({ ...doc, supervisors: (doc.supervisors ?? []).map((s, i) => (i === 0 ? { ...s, ref: captain } : s)) }), graphId: doc.graph_id, units: [] };
    graphId = rewritten.graphId;
    path = join(dir, `${graphId}.yaml`);
    writeFileSync(path, rewritten.yaml);
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n');
    // ELAN-CODE-BODY-PLACEMENT (12-06 dev-mission rehearsal: «unit not found: author@1»): the rewritten graph lives here, but its
    // unit calls resolve next to the caller (graph-unit-resolver: <caller dir>/units) — the source graph's own units dir is linked
    // in (a junction: Windows refuses a plain link to a person without the right to make one; elsewhere the kind is ignored)
    // so ta-journey's author@1 · author-dialogue@1 resolve exactly as they do from graphs/journey/
    const srcUnits = join(dirname(src), 'units');
    const here = join(dir, 'units');
    if (existsSync(srcUnits) && !existsSync(here)) symlinkSync(resolve(srcUnits), here, 'junction');
  }
  const autopsies: string[] = [];
  let lastFailure: { node: string; death: BodyNodeAnswer['death'] | null } = { node: 'unknown', death: null };
  let summary = ''; let minutes = 0; let calls = 0;
  const visits = new Map<string, number>();
  const classifyKit = createClassifyFailureHandler();
  // the autopsy's classify node runs in the autopsy child run — the failed node's structured death rides into its context
  const classify: InProcessHandler = async (ctx) => {
    const env = isObj(ctx.input) ? ctx.input : {};
    const context = isObj(env.context) ? env.context : {};
    const d = lastFailure.death;
    const death = d ? { kind: d.kind, id: w.runId, ref: `${graphId}:${lastFailure.node}`, at: new Date(0).toISOString(), cls: d.cls, text: `${lastFailure.node} failed` } : undefined;
    const r = await classifyKit({ ...ctx, input: { ...env, context: { ...context, ...(death ? { death } : {}) } } });
    autopsies.push(`${lastFailure.node} → ${r.outcome}`);
    return r;
  };
  const bodyNode: InProcessHandler = async (ctx) => {
    const v = (visits.get(ctx.nodeId) ?? 0) + 1; visits.set(ctx.nodeId, v);
    const a = await w.world!(ctx.nodeId, v, { ask: w.ask, context: w.context });
    minutes += a.minutes ?? 0; calls += a.calls ?? 0;
    if (a.summary) summary = a.summary;
    if (a.death) lastFailure = { node: ctx.nodeId, death: a.death };
    return { ok: true, outcome: a.outcome, result: { summary: a.summary ?? '', ...(a.death ? { failureClass: a.death.cls } : {}) } };
  };
  const state = await runGraph(path, {
    runId: w.runId, input: { ask: w.ask, context: w.context, prior: {} }, quiet: true, ...(w.dryRun ? { dryRun: true } : {}),
    deps: {
      root: w.root,
      ...(w.runBash ? { runBash: w.runBash } : {}),
      ...(w.world ? { inProcessHandlers: { ...(w.handlers ?? {}), 'classify-failure': classify, [WORLD_NODE_HANDLER]: bodyNode } }
        : w.handlers ? { inProcessHandlers: w.handlers } : {}),
    },
  });
  const last = state.path.at(-1) ?? '';
  const outcome = doc.terminal_nodes.includes(last) ? last : state.status;
  const ok = outcome === (doc.terminal_nodes[0] ?? 'done');
  return { graphId, runId: w.runId, status: state.status, outcome, ok, path: [...state.path], autopsies,
    supervisor: { declared, acting, fallback }, summary: ok ? `${graphId} done` : summary || `${graphId} ${outcome}`, minutes, calls };
}
