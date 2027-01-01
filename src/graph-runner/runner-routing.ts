import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { evaluateOverlayCondition, type OverlayConditionVerdict } from '../self-implement/graph-condition-eval.js';
import type { GraphEdgeSpec, GraphNodeSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import type { DecisionNodeEvaluation } from './decision-node.js';

export type PlannedStep = { outcome?: string; to: string };

const LOOP_TERMINAL_STATUS: Readonly<Record<string, Readonly<Record<string, 'done' | 'failed'>>>> = {
  'ta-journey': { done: 'done', failed: 'failed', 'needs-human': 'failed', rework: 'failed' },
  'default-loop': { landed: 'done', stopped: 'failed' },
  'document-loop': { landed: 'done', 'document-blocked': 'failed', 'needs-human': 'failed' },
  'operate-loop': { landed: 'done', 'operate-blocked': 'failed', 'needs-human': 'failed' },
  'research-loop': { landed: 'done', 'needs-human': 'failed' },
};

export function topLevelTerminalStatus(graphId: string, terminal: string): 'done' | 'failed' | undefined {
  const aliases = Object.hasOwn(LOOP_TERMINAL_STATUS, graphId) ? LOOP_TERMINAL_STATUS[graphId] : undefined;
  if (aliases) return Object.hasOwn(aliases, terminal) ? aliases[terminal] : undefined;
  if (terminal === 'needs-human' || terminal === 'rework') return 'failed';
  return terminal === 'done' || terminal === 'failed' ? terminal : undefined;
}

/** Resolve a top-level terminal node's status, honoring YAML-declared `terminal_status` before legacy loop aliases. */
function graphTerminalStatus(graph: Pick<GraphTemplateSpec, 'graphId' | 'terminalStatus'>, terminal: string): 'done' | 'failed' | undefined {
  if (graph.terminalStatus && Object.hasOwn(graph.terminalStatus, terminal)) return graph.terminalStatus[terminal];
  return topLevelTerminalStatus(graph.graphId, terminal);
}

/** Shortest declared route (map/to edges only — fallbacks are not a success branch) to a terminal that maps to `done`.
 * Ties keep the first declared outcome, so the plan follows the YAML's own order. A unit call only takes its first
 * declared exit (the same stand-in a plain dry run uses) — its `rework` exit is a shortcut, not the success path. */
export function planHarnessLoopRoute(graph: GraphTemplateSpec, unitSuccessExit: (nodeId: string) => string | undefined): Map<string, PlannedStep> {
  const candidates = new Map<string, PlannedStep[]>();
  for (const node of graph.nodes) {
    const edge = graph.edges.find((item) => item.from === node.nodeId);
    if (!edge) continue;
    const exit = unitSuccessExit(node.nodeId);
    candidates.set(node.nodeId, edge.to !== undefined ? [{ to: edge.to }]
      : Object.entries(edge.map ?? {}).filter(([outcome]) => exit === undefined || outcome === exit).map(([outcome, to]) => ({ outcome, to })));
  }
  const distance = new Map<string, number>();
  for (const terminal of graph.terminalNodes) if (graphTerminalStatus(graph, terminal) === 'done') distance.set(terminal, 0);
  const route = new Map<string, PlannedStep>();
  for (let changed = true; changed;) {
    changed = false;
    for (const [nodeId, steps] of candidates) {
      if (graph.terminalNodes.includes(nodeId)) continue;
      let best: { step: PlannedStep; d: number } | undefined;
      for (const step of steps) {
        const d = distance.get(step.to);
        if (d !== undefined && (!best || d + 1 < best.d)) best = { step, d: d + 1 };
      }
      if (best && (distance.get(nodeId) ?? Infinity) > best.d) {
        distance.set(nodeId, best.d);
        route.set(nodeId, best.step);
        changed = true;
      }
    }
  }
  return route;
}

/** One `when` condition the selector evaluated, in declared order. */
export interface GraphEdgeConditionCheck {
  readonly when: string;
  readonly to: string;
  readonly verdict: OverlayConditionVerdict['kind'];
}

/** GRAPH-WHEN-EVAL — the edge the selector chose and why.
 *  `edge` = node has no `when` edge (legacy first-edge rule, unchanged) · `when` = first true condition ·
 *  `default` = no condition held, the unconditional edge decided · `no-route` = no condition held and no
 *  unconditional edge exists · `unevaluable` = a declared condition could not be compared (never folded to false). */
export interface GraphEdgeChoice {
  readonly to: string | undefined;
  readonly via: 'edge' | 'when' | 'default' | 'no-route' | 'unevaluable';
  readonly condition?: string;
  readonly checked: readonly GraphEdgeConditionCheck[];
  readonly fallbackExhausted?: boolean;
}

export type CapabilityAvailability = ReadonlySet<string> | readonly string[] | Readonly<Record<string, boolean>> | ((capability: string) => boolean);

export function toCapabilityChecker(available?: CapabilityAvailability): (capability: string) => boolean {
  if (!available) return () => false;
  if (typeof available === 'function') return available;
  if (available instanceof Set) return (capability) => available.has(capability);
  if (Array.isArray(available)) {
    const set = new Set(available);
    return (capability) => set.has(capability);
  }
  return (capability) => Object.hasOwn(available, capability) && (available as Readonly<Record<string, boolean>>)[capability] === true;
}

/** Resolve the declared destination, then try eligible fallbacks in declaration order. */
function routeEdge(edge: GraphEdgeSpec, exitOutcome: 'ok' | 'fail', namedOutcome: string | undefined,
  hasCapability: (capability: string) => boolean): { to: string | undefined; fallbackExhausted?: boolean } {
  // A static edge is only a success continuation, including its fallbacks.
  if (edge.to !== undefined && exitOutcome !== 'ok') return { to: undefined };
  if (edge.to === undefined && edge.on !== 'outcome') throw new Error(`unsupported edge condition: ${edge.on}`);
  const target = edge.to ?? (namedOutcome !== undefined && edge.map && Object.hasOwn(edge.map, namedOutcome)
    ? edge.map[namedOutcome] : edge.map?.[exitOutcome]);
  const eligible = (candidate: { requires: readonly string[] }) => candidate.requires.every(name => hasCapability(name));
  const targetRequirements = edge.fallback?.find(candidate => candidate.node === target);
  if (target !== undefined && (!targetRequirements || eligible(targetRequirements))) return { to: target };
  const candidate = edge.fallback?.find(item => eligible(item));
  if (candidate) return { to: candidate.node };
  return edge.fallback?.length ? { to: undefined, fallbackExhausted: true } : { to: undefined };
}

/** The state a `when` condition may read: scalar run input keys plus the previous node's **declared**
 *  contract output fields (an undeclared field is invisible). A declared output field shadows a run key
 *  of the same name — the node that just ran is the fresher observation. */
export function graphWhenConditionState(input: unknown, node: Pick<GraphNodeSpec, 'contract'> | undefined,
  output: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  const state: Record<string, unknown> = Object.create(null);
  const scalar = (value: unknown): boolean => typeof value === 'string' || typeof value === 'boolean'
    || (typeof value === 'number' && Number.isFinite(value));
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) if (scalar(value)) state[key] = value;
  }
  for (const key of node?.contract?.outputs ?? []) {
    if (output && Object.hasOwn(output, key) && scalar(output[key])) state[key] = output[key];
  }
  return state;
}

/** Production edge selection shared by runGraph and the graph simulator device.
 *  A node with `when` edges evaluates them in declared order with the shared overlay-condition evaluator
 *  (one grammar · `key op literal`); the first true one wins, otherwise the unconditional edge routes with
 *  the unchanged `to`/`on: outcome` rules. `when` edges are success continuations — a failed node goes
 *  straight to its unconditional edge. A node without `when` edges keeps the legacy first-edge rule. */
export function selectNextEdge(edges: readonly GraphEdgeSpec[], nodeId: string, exitOutcome: 'ok' | 'fail', namedOutcome?: string,
  conditionState: Readonly<Record<string, unknown>> = {}, availableCapabilities?: CapabilityAvailability): GraphEdgeChoice {
  const capabilities = toCapabilityChecker(availableCapabilities);
  const outgoing = edges.filter((item) => item.from === nodeId);
  const conditional = outgoing.filter((item) => item.when !== undefined && item.to !== undefined);
  if (conditional.length === 0) {
    const edge = outgoing[0];
    return { ...(edge ? routeEdge(edge, exitOutcome, namedOutcome, capabilities) : { to: undefined }), via: 'edge', checked: [] };
  }
  const checked: GraphEdgeConditionCheck[] = [];
  if (exitOutcome === 'ok') {
    for (const edge of conditional) {
      const verdict = evaluateOverlayCondition(edge.when, conditionState).kind;
      checked.push({ when: edge.when!, to: edge.to!, verdict });
      if (verdict === 'unparseable') return { to: undefined, via: 'unevaluable', condition: edge.when!, checked };
      if (verdict === 'applies') return { to: edge.to, via: 'when', condition: edge.when!, checked };
    }
  }
  const fallback = outgoing.find((item) => item.when === undefined);
  // Only a success with no matching condition and no unconditional edge is a routing hole; a failed node just stops.
  if (!fallback) return { to: undefined, via: exitOutcome === 'ok' ? 'no-route' : 'edge', checked };
  return { ...routeEdge(fallback, exitOutcome, namedOutcome, capabilities), via: 'default', checked };
}

export function nextNode(edges: readonly GraphEdgeSpec[], nodeId: string, exitOutcome: 'ok' | 'fail', namedOutcome?: string,
  conditionState?: Readonly<Record<string, unknown>>, capabilities?: CapabilityAvailability): string | undefined {
  return selectNextEdge(edges, nodeId, exitOutcome, namedOutcome, conditionState, capabilities).to;
}

/** Route a first-class decision node evaluation onto outgoing outcome/when edges (GRAPH-DECISION-NODE). */
export function routeDecisionNode(
  edges: readonly GraphEdgeSpec[],
  nodeId: string,
  decision: DecisionNodeEvaluation,
  conditionState: Readonly<Record<string, unknown>> = {},
): { readonly choice: GraphEdgeChoice; readonly nextNodeId: string | undefined; readonly outcome: string } {
  const mergedState: Record<string, unknown> = {
    ...conditionState,
    decision_outcome: decision.outcome,
    decision_confidence: decision.confidence,
    decision_routed_hitl: decision.routedToHitl,
    ...(decision.choice ? { decision_choice: decision.choice } : {}),
  };
  const edgeChoice = selectNextEdge(
    edges,
    nodeId,
    decision.ok ? 'ok' : 'fail',
    decision.outcome,
    mergedState,
  );
  return {
    choice: edgeChoice,
    nextNodeId: edgeChoice.to,
    outcome: decision.outcome,
  };
}

export function releaseRouteReachesKnownIssues(edges: readonly GraphEdgeSpec[], startAt: string): boolean {
  const forbidden = new Set(['publish', 'approve-publish']);
  const reaches = (cursor: string | undefined, seen: ReadonlySet<string>): boolean => {
    if (!cursor || forbidden.has(cursor) || seen.has(cursor)) return false;
    if (cursor === 'known-issues') return true;
    const edge = edges.find((candidate) => candidate.from === cursor);
    if (!edge) return false;
    const visited = new Set(seen).add(cursor);
    if (edge.branches) {
      if (Object.values(edge.branches).flat().some((nodeId) => forbidden.has(nodeId))) return false;
      return reaches(edge.join, visited);
    }
    // This release switch has two valid success exits, neither named "ok".
    // An owner waiver may continue only if both exits reach known-issues before publication.
    if (cursor === 'gate-cutover-switch') {
      return !!edge.map?.legacy && !!edge.map?.audit
        && reaches(edge.map.legacy, visited) && reaches(edge.map.audit, visited);
    }
    return reaches(nextNode(edges, cursor, 'ok', 'ok'), visited);
  };
  return reaches(startAt, new Set());
}

export function fanOutGraphSource(source: string, graph: GraphTemplateSpec, branchNode: string): string {
  const document = parseYaml(source) as Record<string, unknown>;
  const terminals = graph.terminalNodes;
  const done = graph.unit ? terminals.find((terminal) => terminal === 'done')
    : terminals.find((terminal) => graphTerminalStatus(graph, terminal) === 'done');
  const failed = graph.unit ? terminals.find((terminal) => terminal === 'failed')
    : terminals.find((terminal) => graphTerminalStatus(graph, terminal) === 'failed');
  if (!done || !failed) throw new Error(`fan-out requires declared success and failure terminals: ${graph.graphId}`);
  if (document.apiVersion === 'elanous.dev/graph/v2') {
    const idMatch = /^(.*)__map_(\d+)$/.exec(branchNode);
    const originalId = idMatch?.[1];
    const sourceNodes = Array.isArray(document.nodes) ? document.nodes.filter((entry): entry is Record<string, unknown> =>
      !!entry && typeof entry === 'object' && !Array.isArray(entry)) : [];
    const sourceMapNode = originalId ? sourceNodes.find((entry) => entry.id === originalId && entry.map && typeof entry.map === 'object') : undefined;
    const loweredBranch = graph.nodes.find((node) => node.nodeId === branchNode);
    const loweredInput = loweredBranch?.input && typeof loweredBranch.input === 'object' && !Array.isArray(loweredBranch.input)
      ? loweredBranch.input as Record<string, unknown> : undefined;
    const mapItem = loweredInput?.__graphV2MapItem;
    const directNode = sourceNodes.find((entry) => entry.id === branchNode);
    if (directNode) {
      const { needs: _needs, ...branchSource } = directNode;
      document.nodes = [branchSource];
    } else {
      if (!sourceMapNode || !mapItem) throw new Error(`cannot reconstruct lowered static map branch: ${branchNode}`);
      const { map: _map, ...branchSource } = sourceMapNode;
      const priorWith = branchSource.with && typeof branchSource.with === 'object' && !Array.isArray(branchSource.with)
        ? branchSource.with as Record<string, unknown> : {};
      // A lowered map branch binds its item from the parent outputs.
      document.nodes = [{ ...branchSource, id: branchNode, with: { ...priorWith, __graphV2MapItem: mapItem } }];
    }
    document.entry = branchNode;
  } else {
    document.entry_node = branchNode;
    if (Array.isArray(document.nodes)) {
      document.nodes = document.nodes.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const { needs: _needs, ...node } = entry as Record<string, unknown>;
        return node;
      });
    }
  }
  // The branch is the only way into its own run, in both forms of the text.
  if (document.unit && typeof document.unit === 'object' && !Array.isArray(document.unit)) {
    document.unit = { ...document.unit, entries: [branchNode] };
  }
  const childNodeIds = new Set((Array.isArray(document.nodes) ? document.nodes : []).flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const node = entry as Record<string, unknown>;
    const id = typeof node.id === 'string' ? node.id : node.node_id;
    return typeof id === 'string' ? [id] : [];
  }));
  const unitNodeIds = new Set(graph.nodes.filter((node) => node.kind === 'subgraph' && childNodeIds.has(node.nodeId))
    .map((node) => node.nodeId));
  const unitEdges = Array.isArray(document.edges) ? document.edges.filter((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const from = (entry as Record<string, unknown>).from;
    return typeof from === 'string' && unitNodeIds.has(from);
  }) : [];
  // Keep unrelated unit exit contracts intact while the fan-out child executes just its selected branch.
  document.edges = unitNodeIds.has(branchNode)
    ? unitEdges
    : [...unitEdges, { from: branchNode, on: 'outcome', map: { ok: done, fail: failed, error: failed } }];
  return stringifyYaml(document);
}
