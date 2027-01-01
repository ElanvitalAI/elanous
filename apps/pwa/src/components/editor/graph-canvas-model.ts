import { Document, isMap, isSeq, parse as parseYaml, parseDocument } from 'yaml';
import { GRAPH_LAYOUT_API_VERSION, parseGraphLayoutYaml, stringifyGraphLayoutYaml, type GraphLayoutFile } from '../../../../../src/graph-v2/layout-file';
import type { GraphValidationResponse } from '../../nexus/client';
import {
  addRunGraphNode,
  readRunGraphYaml,
  writeRunGraphYaml,
} from '../../lib/run-graph-yaml-edit';
import { layeredPositions } from '../../lib/graph-edge-route';
import { collapseGroups, GROUP_NODE_PREFIX, groupNames, groupOf, isGroupNodeId, type GroupedRunGraph } from './graph-groups';
import type { RunStep } from '../../../../../src/self-implement/run-step-types';
import { resolveNodeBodyBrain, setNodeBodyBrain, type BodyBrainChoice, type BodyBrainPolicy, type ElanPortsLike, type NodeBodyBrainView, type RoutedBrain } from '../workflows/node-body-brain';

/** Read-only projection for the editor. The YAML source and its node positions never change when a unit is folded. */
export function canvasGroupGraph(graph: CanvasGraph): GroupedRunGraph {
  return {
    id: graph.graphId, source: 'mine', editable: true,
    entry_node: graph.entry ?? '', terminal_nodes: graph.terminals,
    nodes: graph.nodes.map((node) => ({
      node_id: node.id, kind: node.kind, recipe: node.recipe, max_visits: node.maxVisits,
      ...(typeof node.extra?.group === 'string' ? { group: node.extra.group } : {}),
    })),
    edges: graph.edges.map((edge) => edge.outcome
      ? { from: edge.from, on: 'outcome', map: { [edge.outcome]: edge.to } }
      : { from: edge.from, to: edge.to }),
  };
}

export function projectCanvasGroups(graph: CanvasGraph, collapsed: ReadonlySet<string>, inside: string | null = null): CanvasGraph {
  const source = canvasGroupGraph(graph);
  const names = groupNames(source);
  if (names.length === 0 || (!inside && !names.some((name) => collapsed.has(name)))) return graph;
  const groups = groupOf(source);
  const view = inside && names.includes(inside)
    ? { ...source, nodes: source.nodes.filter((node) => groups.get(node.node_id) === inside),
        edges: source.edges.flatMap((edge) => {
          if (groups.get(edge.from) !== inside) return [];
          if (edge.to) return groups.get(edge.to) === inside ? [edge] : [];
          const map = Object.fromEntries(Object.entries(edge.map ?? {}).filter(([, to]) => groups.get(to) === inside));
          return Object.keys(map).length ? [{ from: edge.from, on: edge.on, map }] : [];
        }),
      }
    : collapseGroups(source, collapsed).graph;
  const originals = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodes: CanvasNode[] = view.nodes.map((node) => {
    const original = originals.get(node.node_id);
    if (original) return original;
    const first = graph.nodes.find((candidate) => groups.get(candidate.id) === node.group)!;
    return { id: node.node_id, kind: node.kind, recipe: node.recipe, maxVisits: node.max_visits, x: first.x, y: first.y };
  });
  const edges: CanvasEdge[] = view.edges.flatMap((edge) => edge.to
    ? [{ from: edge.from, to: edge.to, outcome: '' }]
    : Object.entries(edge.map ?? {}).map(([outcome, to]) => ({ from: edge.from, to, outcome })));
  const known = new Set(nodes.map((node) => node.id));
  const resolve = inside ? (id: string) => id : collapseGroups(source, collapsed).resolve;
  const resolvedEntry = resolve(graph.entry ?? '');
  const entry = known.has(resolvedEntry) ? resolvedEntry : (nodes[0]?.id ?? null);
  return { ...graph, nodes, edges, entry, terminals: [...new Set(graph.terminals.map(resolve))].filter((id) => known.has(id)) };
}

/** Pure model behind the custom graph canvas (CGE-EDIT). No DOM — every edit returns a new graph.
 *  YAML goes through the existing run-graph-yaml-edit helpers; the server loader stays the authority
 *  (`/v1/graphs/validate` · parseGraphTemplateYaml). The local check only catches what the editor must
 *  pin to a node before a round trip, plus duplicate ids, which the loader does not reject. */

export interface CanvasNode {
  id: string;
  kind: string;
  recipe: string;
  maxVisits: number;
  x: number;
  y: number;
  /** Loader fields the canvas does not edit (contract, progress, fan_out…) — kept as loaded. */
  extra?: Record<string, unknown>;
}

/** `outcome` empty = unconditional `to` edge; otherwise one entry of the `on: outcome` map. */
export interface CanvasEdge {
  from: string;
  to: string;
  outcome: string;
  /** Original YAML map index; preserves distinct `on` maps while the canvas splits their entries. */
  sourceMapIndex?: number;
  /** Edge fields the canvas does not edit (`on` of a loaded map edge, fallback, observed) — kept as loaded. */
  extra?: Record<string, unknown>;
}

export interface CanvasOperationsSummary {
  owner: string | null;
  trigger: string | null;
  handlers: string[];
  commands: string[];
}

function metadataString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') return JSON.stringify(value);
  return null;
}

/** Operations-weave facts shown beside the graph without rewriting the source document. */
export function canvasOperationsSummary(graph: CanvasGraph): CanvasOperationsSummary {
  const extra = graph.extra ?? {};
  const loop = extra.loop && typeof extra.loop === 'object' && !Array.isArray(extra.loop) ? extra.loop as Record<string, unknown> : {};
  const ops = extra.ops && typeof extra.ops === 'object' && !Array.isArray(extra.ops) ? extra.ops as Record<string, unknown> : {};
  const trigger = ops.trigger ?? loop.trigger ?? extra.trigger;
  const recipes = graph.nodes.map((node) => node.recipe);
  return {
    owner: metadataString(ops.owner ?? loop.owner ?? extra.owner),
    trigger: metadataString(trigger),
    handlers: [...new Set(recipes.filter((recipe) => recipe.startsWith('handler:')).map((recipe) => recipe.slice('handler:'.length)))],
    commands: [...new Set(recipes.filter((recipe) => recipe.startsWith('cmd:')).map((recipe) => recipe.slice('cmd:'.length)))],
  };
}

export interface CanvasGraph {
  graphId: string;
  entry: string | null;
  /** End nodes are chosen explicitly (`terminal_nodes`) — a node may end the run and still route `fail` back. */
  terminals: string[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** Branch-only edges cannot be edited by this canvas; retain their original position and fields. */
  opaqueEdges?: Array<{ index: number; value: Record<string, unknown> }>;
  /** Top-level loader fields the canvas does not edit (version, loop, run_contract, state…) — kept as loaded. */
  extra?: Record<string, unknown>;
  /** CANVAS-LAYOUT-FILE — the loaded YAML bytes and their semantic fingerprint (coordinates excluded).
   *  While the fingerprint still matches, toYaml returns these bytes: a coordinate-only change never rewrites the graph. */
  source?: { yaml: string; semantic: string; v2?: boolean };
  /** CANVAS-LAYOUT-FILE — the loaded sidecar (w · collapsed · groups · notes · viewport kept for the next save). */
  layout?: GraphLayoutFile;
}

/** Run-time facts live beside the editable YAML graph; replay never writes them into graph.extra. */
export interface CanvasRunNode {
  visit?: number;
  enteredAt?: string;
  outcome?: string;
  exitedAt?: string;
  skipped?: { reason: string; condition?: string; at: string };
}

export interface CanvasRunUnit {
  node: string;
  unit: string;
  childRunId: string;
  resolution: number;
  expanded: boolean;
}

export interface CanvasRunModel {
  graph: CanvasGraph;
  nodes: Record<string, CanvasRunNode>;
  taken: Array<Extract<RunStep, { type: 'edge-taken' }>>;
  units: CanvasRunUnit[];
  lastSeq: number;
}

/** Construct a run overlay without modifying the source graph or its saved layout. */
export function initialCanvasRunModel(graph: CanvasGraph): CanvasRunModel {
  return { graph, nodes: {}, taken: [], units: [], lastSeq: 0 };
}

/** Apply one projected step. An already-applied seq cannot roll the canvas backwards. */
export function applyCanvasRunStep(model: CanvasRunModel, step: RunStep): CanvasRunModel {
  if (step.seq <= model.lastSeq) return model;
  const { graph, nodes, taken, units } = model;
  switch (step.type) {
    case 'node-enter':
      return { ...model, lastSeq: step.seq, nodes: { ...nodes, [step.node]: { ...nodes[step.node], visit: step.visit, enteredAt: step.ts, outcome: undefined, exitedAt: undefined, skipped: undefined } } };
    case 'node-exit':
      return { ...model, lastSeq: step.seq, nodes: { ...nodes, [step.node]: { ...nodes[step.node], outcome: step.outcome, exitedAt: step.ts } } };
    case 'node-skipped':
      return { ...model, lastSeq: step.seq, nodes: { ...nodes, [step.node]: { ...nodes[step.node], skipped: { reason: step.reason, ...(step.condition ? { condition: step.condition } : {}), at: step.ts } } } };
    case 'edge-taken':
      return { ...model, lastSeq: step.seq, taken: [...taken, step] };
    case 'node-added':
      return { ...model, lastSeq: step.seq, graph: addNode(graph, { id: step.node, kind: step.kind }).graph };
    case 'edge-rerouted':
      return { ...model, lastSeq: step.seq, graph: {
        ...graph, edges: graph.edges.map((edge) => edge.from === step.from && edge.outcome === step.outcome && edge.to === step.was
          ? { ...edge, to: step.to } : edge),
      } };
    case 'priority-changed':
      return { ...model, lastSeq: step.seq };
    case 'unit-expanded':
      return { ...model, lastSeq: step.seq, units: [
        ...units.filter((unit) => unit.node !== step.node || unit.unit !== step.unit),
        { node: step.node, unit: step.unit, childRunId: step.childRunId, resolution: step.resolution, expanded: true },
      ] };
    case 'unit-collapsed':
      return { ...model, lastSeq: step.seq, units: units.map((unit) => unit.node === step.node
        ? { ...unit, resolution: step.resolution, expanded: false } : unit) };
  }
}

/** Replay all shared steps in seq order, including the last one (not timestamp or arrival order). */
export function applyCanvasRunSteps(graph: CanvasGraph, steps: readonly RunStep[]): CanvasRunModel {
  return [...steps].sort((a, b) => a.seq - b.seq).reduce(applyCanvasRunStep, initialCanvasRunModel(graph));
}

export interface CanvasIssue {
  message: string;
  nodeId?: string;
  edgeIndex?: number;
  source: 'local' | 'server';
}

export const GRAPH_ID_PATTERN = /^[a-z0-9-]+$/;
/** Names the graph store keeps for itself (the save API answers 400 reserved-id). */
export const RESERVED_GRAPH_IDS: readonly string[] = ['recipes', 'overlay', 'overlays'];
/** Outcome names offered for edge labels (the graph runner routes on these). */
export const OUTCOME_SUGGESTIONS = ['ok', 'rework', 'fail'] as const;

/** Default recipe: the graph runner reads `cmd:<node_id>` from recipes.yaml. */
export function defaultRecipe(nodeId: string): string {
  return `cmd:${nodeId}`;
}
export const OUTCOME_ON = 'outcome';

export function emptyGraph(graphId = 'my-graph'): CanvasGraph {
  return { graphId, entry: null, terminals: [], nodes: [], edges: [] };
}

/** Next free id like `agent-1`; plugin kinds (`p:kind`) use their short name. */
export function nextNodeId(graph: CanvasGraph, kind: string): string {
  const base = (kind.split(':').pop() ?? 'node').replace(/[^A-Za-z0-9_-]/g, '-') || 'node';
  const taken = new Set(graph.nodes.map((node) => node.id));
  for (let n = 1; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export type CanvasFlow = 'horizontal' | 'vertical';

/** Tap-to-add placement so plan→build→review→done reads as one line: left to right (five per row) on a
 *  wide canvas, top to bottom on a phone-width one. */
export function nextNodePosition(graph: CanvasGraph, flow: CanvasFlow = 'horizontal'): { x: number; y: number } {
  const n = graph.nodes.length;
  if (flow === 'vertical') return { x: 40, y: 40 + n * 130 };
  return { x: 40 + (n % 5) * 240, y: 40 + Math.floor(n / 5) * 180 };
}

/** A back edge (rework/loop) points against the reading direction; the canvas routes it around the side. */
export function isBackEdge(graph: CanvasGraph, edge: CanvasEdge, flow: CanvasFlow = 'horizontal'): boolean {
  const from = graph.nodes.find((node) => node.id === edge.from);
  const to = graph.nodes.find((node) => node.id === edge.to);
  if (!from || !to) return false;
  return flow === 'vertical' ? to.y <= from.y : to.x <= from.x;
}

export function addNode(
  graph: CanvasGraph,
  input: { kind: string; id?: string; recipe?: string; maxVisits?: number; x?: number; y?: number; flow?: CanvasFlow },
): { graph: CanvasGraph; id: string } {
  const id = input.id ?? nextNodeId(graph, input.kind);
  if (graph.nodes.some((node) => node.id === id)) throw new Error(`이미 있는 노드 id 입니다: ${id}`);
  const at = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : nextNodePosition(graph, input.flow);
  const node: CanvasNode = { id, kind: input.kind, recipe: input.recipe ?? defaultRecipe(id), maxVisits: input.maxVisits ?? 1, ...at };
  return { graph: { ...graph, entry: graph.entry ?? id, nodes: [...graph.nodes, node] }, id };
}

/** The design palette card uses the existing gen-job capability, not a new runner kind. */
export function designGenCard(provider?: { installed: boolean; costWords?: string | null }): { label: string; cost: string; connect: string | null } {
  return { label: 'Design', cost: provider?.costWords?.trim() || 'cost not told', connect: provider?.installed ? null : 'Connect a design provider' };
}

export function addDesignGenNode(graph: CanvasGraph, input: { x?: number; y?: number; flow?: CanvasFlow; options?: Record<string, unknown> } = {}): { graph: CanvasGraph; id: string } {
  if (!graph.source && graph.nodes.length === 0 && graph.edges.length === 0) {
    const id = nextNodeId(graph, 'extract');
    const yaml = new Document({ apiVersion: 'elanous.dev/graph/v2', graph: { id: graph.graphId, version: '1.0.0', layer: 'flow', purpose: 'Generate a design' }, entry: id,
      nodes: [{ id, type: 'extract', requires: 'gen-job.generate@1', with: { provider: 'design', options: input.options ?? {}, result: 'mediaRef' } }],
      edges: [{ from: id, on: 'outcome', map: { ok: 'done', fail: 'failed' } }], terminal: ['done', 'failed'] }).toString();
    const loaded = fromYaml(yaml);
    const at = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : nextNodePosition(graph, input.flow);
    return { id, graph: { ...loaded, nodes: loaded.nodes.map(node => ({ ...node, ...at })) } };
  }
  const added = addNode(graph, { kind: 'extract', recipe: 'none', ...input });
  return { ...added, graph: { ...added.graph, nodes: added.graph.nodes.map(node => node.id === added.id
    ? { ...node, extra: { requires: 'gen-job.generate@1', with: { provider: 'design', options: input.options ?? {}, result: 'mediaRef' } } }
    : node) } };
}

export function videoGenCard(): { label: string; cost: string; connect: string } {
  return { label: 'Video', cost: 'cost not told', connect: 'Connect a video compute seat' };
}

export function addVideoGenNode(graph: CanvasGraph, input: { x?: number; y?: number; flow?: CanvasFlow } = {}): { graph: CanvasGraph; id: string } {
  if (!graph.source && graph.nodes.length === 0 && graph.edges.length === 0) {
    const id = nextNodeId(graph, 'extract');
    const yaml = new Document({ apiVersion: 'elanous.dev/graph/v2', graph: { id: graph.graphId, version: '1.0.0', layer: 'flow', purpose: 'Generate a video' }, entry: id,
      nodes: [{ id, type: 'extract', requires: 'generation.video@1', with: { ask: '$input.ask', imagePath: '$input.imagePath' } }],
      edges: [{ from: id, on: 'outcome', map: { ok: 'done', fail: 'failed' } }], terminal: ['done', 'failed'] }).toString();
    const loaded = fromYaml(yaml);
    const at = input.x !== undefined && input.y !== undefined ? { x: input.x, y: input.y } : nextNodePosition(graph, input.flow);
    return { id, graph: { ...loaded, nodes: loaded.nodes.map(node => ({ ...node, ...at })) } };
  }
  const added = addNode(graph, { kind: 'extract', recipe: 'none', ...input });
  return { ...added, graph: { ...added.graph, nodes: added.graph.nodes.map(node => node.id === added.id
    ? { ...node, extra: { requires: 'generation.video@1', with: { ask: '$input.ask', imagePath: '$input.imagePath' } } } : node) } };
}

export function moveNode(graph: CanvasGraph, id: string, x: number, y: number): CanvasGraph {
  return { ...graph, nodes: graph.nodes.map((node) => node.id === id ? { ...node, x, y } : node) };
}

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** Case-insensitive node search across id, kind, recipe, and optional display label. */
export function searchNodes(graph: CanvasGraph, query: string, labels?: Record<string, string>): CanvasNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return graph.nodes.filter((node) =>
    node.id.toLowerCase().includes(q)
    || node.kind.toLowerCase().includes(q)
    || node.recipe.toLowerCase().includes(q)
    || (labels?.[node.id]?.toLowerCase().includes(q) ?? false));
}

/** Align the given nodes along one edge or center axis; fewer than 2 matching nodes is a no-op. */
export function alignNodes(graph: CanvasGraph, nodeIds: readonly string[], mode: AlignMode): CanvasGraph {
  const idSet = new Set(nodeIds);
  const targets = graph.nodes.filter((node) => idSet.has(node.id));
  if (targets.length < 2) return graph;
  const xs = targets.map((node) => node.x);
  const ys = targets.map((node) => node.y);
  const axis = mode === 'left' || mode === 'center' || mode === 'right' ? 'x' : 'y';
  const targetValue = mode === 'left' ? Math.min(...xs)
    : mode === 'right' ? Math.max(...xs)
    : mode === 'center' ? Math.round((Math.min(...xs) + Math.max(...xs)) / 2)
    : mode === 'top' ? Math.min(...ys)
    : mode === 'bottom' ? Math.max(...ys)
    : Math.round((Math.min(...ys) + Math.max(...ys)) / 2);
  return {
    ...graph,
    nodes: graph.nodes.map((node) => idSet.has(node.id) ? { ...node, [axis]: targetValue } : node),
  };
}

/** Nudge selected nodes by (dx, dy). */
export function nudgeNodes(graph: CanvasGraph, nodeIds: readonly string[], dx: number, dy: number): CanvasGraph {
  if (nodeIds.length === 0 || (dx === 0 && dy === 0)) return graph;
  const idSet = new Set(nodeIds);
  return {
    ...graph,
    nodes: graph.nodes.map((node) => idSet.has(node.id) ? { ...node, x: node.x + dx, y: node.y + dy } : node),
  };
}

/** Duplicate an existing node slightly offset on the canvas, preserving its kind, recipe, and extra fields. */
export function duplicateNode(graph: CanvasGraph, id: string, flow: CanvasFlow = 'horizontal'): { graph: CanvasGraph; id: string } {
  const source = graph.nodes.find((node) => node.id === id);
  if (!source) throw new Error(`Node "${id}" does not exist`);
  const created = addNode(graph, { kind: source.kind, flow, x: source.x + 40, y: source.y + 40 });
  return {
    id: created.id,
    graph: {
      ...created.graph,
      nodes: created.graph.nodes.map((node) => node.id === created.id
        ? { ...node, recipe: source.recipe, ...(source.extra ? { extra: structuredClone(source.extra) } : {}) }
        : node),
    },
  };
}

export function connect(graph: CanvasGraph, from: string, to: string, outcome = ''): CanvasGraph {
  const trimmed = outcome.trim();
  if (from === to) throw new Error('같은 노드끼리는 연결할 수 없습니다');
  if (graph.edges.some((edge) => edge.from === from && edge.to === to && edge.outcome === trimmed)) return graph;
  return { ...graph, edges: [...graph.edges, { from, to, outcome: trimmed }] };
}

/** Label for a newly drawn edge: `ok` unless the source already routes by plain `to` edges. */
export function defaultOutcome(graph: CanvasGraph, from: string): string {
  const out = graph.edges.filter((edge) => edge.from === from);
  if (out.some((edge) => !edge.outcome)) return '';
  return OUTCOME_SUGGESTIONS.find((name) => !out.some((edge) => edge.outcome === name)) ?? '';
}

export function updateEdge(graph: CanvasGraph, index: number, patch: Partial<CanvasEdge>): CanvasGraph {
  return {
    ...graph,
    edges: graph.edges.map((edge, i) => {
      if (i !== index) return edge;
      const outcome = (patch.outcome ?? edge.outcome).trim();
      // A loaded edge's kept fields belong to its old form (plain vs outcome map) — drop them when the form changes.
      const { extra, ...rest } = { ...edge, ...patch, outcome };
      return extra && Boolean(outcome) === Boolean(edge.outcome) ? { ...rest, extra } : rest;
    }),
  };
}

export function removeEdge(graph: CanvasGraph, index: number): CanvasGraph {
  return { ...graph, edges: graph.edges.filter((_, i) => i !== index) };
}

/** Rename carries edges and the entry along. */
export function updateNode(graph: CanvasGraph, id: string, patch: Partial<Omit<CanvasNode, 'x' | 'y'>>): CanvasGraph {
  const nextId = patch.id?.trim();
  if (nextId !== undefined && nextId !== id) {
    if (!nextId) throw new Error('노드 id 는 비울 수 없습니다');
    if (graph.nodes.some((node) => node.id === nextId)) throw new Error(`이미 있는 노드 id 입니다: ${nextId}`);
  }
  const rename = (value: string) => (nextId && value === id ? nextId : value);
  return {
    ...graph,
    entry: graph.entry === null ? null : rename(graph.entry),
    terminals: graph.terminals.map(rename),
    nodes: graph.nodes.map((node) => {
      if (node.id !== id) return node;
      // A recipe still at its default follows the rename (`cmd:old` → `cmd:new`).
      const recipe = patch.recipe ?? (nextId && node.recipe === defaultRecipe(id) ? defaultRecipe(nextId) : node.recipe);
      return { ...node, ...patch, id: nextId || id, recipe };
    }),
    edges: graph.edges.map((edge) => ({ ...edge, from: rename(edge.from), to: rename(edge.to) })),
  };
}

export function removeNode(graph: CanvasGraph, id: string): CanvasGraph {
  const nodes = graph.nodes.filter((node) => node.id !== id);
  return {
    ...graph,
    entry: graph.entry === id ? (nodes[0]?.id ?? null) : graph.entry,
    terminals: graph.terminals.filter((terminal) => terminal !== id),
    nodes,
    edges: graph.edges.filter((edge) => edge.from !== id && edge.to !== id),
  };
}

export function setEntry(graph: CanvasGraph, id: string): CanvasGraph {
  return graph.nodes.some((node) => node.id === id) ? { ...graph, entry: id } : graph;
}

export function setGraphId(graph: CanvasGraph, graphId: string): CanvasGraph {
  return { ...graph, graphId: graphId.trim() };
}

export function setTerminal(graph: CanvasGraph, id: string, terminal: boolean): CanvasGraph {
  if (!graph.nodes.some((node) => node.id === id)) return graph;
  const rest = graph.terminals.filter((entry) => entry !== id);
  return { ...graph, terminals: terminal ? [...rest, id] : rest };
}

/** Declared end nodes, in the order they were marked — the loader needs at least one. */
export function terminalNodes(graph: CanvasGraph): string[] {
  const known = new Set(graph.nodes.map((node) => node.id));
  return graph.terminals.filter((id) => graph.source?.v2 || known.has(id));
}

/** The `fail` route of a node (the outcome map entry the run-graph editor already uses). */
export function failTarget(graph: CanvasGraph, from: string): string | null {
  return graph.edges.find((edge) => edge.from === from && edge.outcome === 'fail')?.to ?? null;
}

/** Same conversion as setRunGraphFailTarget: a lone plain `to` edge becomes the `ok` outcome next to `fail`. */
export function setFailTarget(graph: CanvasGraph, from: string, target: string | null): CanvasGraph {
  if (target === from) throw new Error('실패 경로를 자기 자신으로 둘 수 없습니다');
  const edges = graph.edges
    .filter((edge) => !(edge.from === from && edge.outcome === 'fail'))
    .map((edge) => (target !== null && edge.from === from && !edge.outcome ? { ...edge, outcome: 'ok' } : edge));
  return { ...graph, edges: target === null ? edges : [...edges, { from, to: target, outcome: 'fail' }] };
}

/** Everything the YAML can express — coordinates, the loaded bytes and the sidecar excluded. */
function semanticSnapshot(graph: CanvasGraph): string {
  const { nodes, source: _source, layout: _layout, ...rest } = graph;
  return JSON.stringify({ ...rest, nodes: nodes.map(({ x: _x, y: _y, ...node }) => node) });
}

/** Serialize through the shared yaml-edit helpers (same shapes the harness loader reads). */
export function toYaml(graph: CanvasGraph): string {
  if (graph.source && graph.source.semantic === semanticSnapshot(graph)) return graph.source.yaml;
  // v2 is read (and re-laid out) here; writing a semantic v2 edit is the diff writer's job (CANVAS-EDIT-DIFF) —
  // refuse instead of emitting a v1 skeleton over a v2 graph.
  if (graph.source?.v2) {
    const original = fromYaml(graph.source.yaml);
    // Film cards edit their shot payload only. Reject every other structural change,
    // preserving all other nodes and fields in the original YAML document.
    const replacements = new Map<string, unknown>();
    const resetNodes = graph.nodes.map((node, index) => {
      const prior = original.nodes[index];
      if (!prior || node.id !== prior.id || node.extra?.requires !== 'atelier.storyboard-shot@1') return node;
      const nextWith = node.extra.with as Record<string, unknown> | undefined;
      const oldWith = prior.extra?.with as Record<string, unknown> | undefined;
      if (!nextWith?.shot || !oldWith?.shot) return node;
      if (JSON.stringify(nextWith.shot) !== JSON.stringify(oldWith.shot)) replacements.set(node.id, nextWith.shot);
      return { ...node, extra: { ...node.extra, with: { ...nextWith, shot: oldWith.shot } } };
    });
    if (replacements.size && semanticSnapshot({ ...graph, nodes: resetNodes }) === semanticSnapshot(original)) {
      const doc = parseDocument(graph.source.yaml);
      const sequence = doc.get('nodes');
      if (!isSeq(sequence)) throw new Error('Graph nodes are not a list');
      sequence.items.forEach(item => {
        if (!isMap(item)) return;
        const id = item.get('id');
        if (typeof id === 'string' && replacements.has(id)) item.setIn(['with', 'shot'], doc.createNode(replacements.get(id)));
      });
      return doc.toString();
    }
    const existing = new Set(original.nodes.map(node => node.id));
    // Provider selection is a narrow v2 edit: keep the original YAML document and all other fields.
    const normalized = { ...graph, nodes: resetNodes.map(node => {
      const prior = original.nodes.find(candidate => candidate.id === node.id);
      if (!prior) return node;
      const extra = { ...node.extra };
      const withValue = extra.with;
      const priorWith = prior.extra?.with;
      if (withValue === undefined || (withValue && typeof withValue === 'object' && !Array.isArray(withValue))) {
        const config = { ...(withValue as Record<string, unknown> | undefined) };
        delete config.provider;
        if (priorWith && typeof priorWith === 'object' && !Array.isArray(priorWith) && Object.hasOwn(priorWith, 'provider')) {
          extra.with = Object.fromEntries(Object.keys(priorWith).filter(key => key === 'provider' || Object.hasOwn(config, key)).map(key => [key, key === 'provider' ? (priorWith as Record<string, unknown>).provider : config[key]]).concat(Object.keys(config).filter(key => !Object.hasOwn(priorWith, key)).map(key => [key, config[key]])));
        } else if (Object.keys(config).length) extra.with = config;
        else if (priorWith && typeof priorWith === 'object' && !Array.isArray(priorWith) && !Object.keys(priorWith).length) extra.with = {};
        else delete extra.with;
      }
      return { ...node, extra: Object.keys(extra).length ? extra : undefined };
    }) };
    if (semanticSnapshot(normalized) === semanticSnapshot(original)) {
      const doc = parseDocument(graph.source.yaml);
      const nodes = doc.get('nodes');
      if (!isSeq(nodes)) throw new Error('Graph nodes are not a list');
      for (const node of graph.nodes) {
        const prior = original.nodes.find(candidate => candidate.id === node.id);
        const config = node.extra?.with;
        const oldConfig = prior?.extra?.with;
        const provider = config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>).provider : undefined;
        const oldProvider = oldConfig && typeof oldConfig === 'object' && !Array.isArray(oldConfig) ? (oldConfig as Record<string, unknown>).provider : undefined;
        if (provider === oldProvider && !replacements.has(node.id)) continue;
        const map = nodes.items.find(item => isMap(item) && item.get('id') === node.id);
        if (!isMap(map)) throw new Error('Graph node not found');
        if (replacements.has(node.id)) map.setIn(['with', 'shot'], doc.createNode(replacements.get(node.id)));
        if (provider !== oldProvider) {
          if (provider === undefined) map.deleteIn(['with', 'provider']);
          else map.setIn(['with', 'provider'], provider);
        }
      }
      return doc.toString();
    }
    const added = graph.nodes.filter(node => !existing.has(node.id));
    const before = { ...graph, nodes: graph.nodes.filter(node => existing.has(node.id)), entry: original.entry };
    if (added.length && semanticSnapshot(before) === semanticSnapshot(original)
        && added.every(node => node.kind === 'extract' && (node.extra?.requires === 'gen-job.generate@1' || node.extra?.requires === 'generation.design@1' || node.extra?.requires === 'generation.video@1'))) {
      const doc = parseDocument(graph.source.yaml);
      const nodes = doc.get('nodes');
      if (!isSeq(nodes)) throw new Error('Graph nodes are not a list');
      for (const node of added) nodes.add(doc.createNode({ id: node.id, type: node.kind, ...node.extra }));
      if (!original.entry && graph.entry) doc.set('entry', graph.entry);
      return doc.toString();
    }
    throw new Error('graph/v2 의미 편집 저장은 아직 지원하지 않습니다 (CANVAS-EDIT-DIFF) — 좌표만 저장됩니다');
  }
  const skeleton = new Document({
    graph_id: graph.graphId,
    version: typeof graph.extra?.version === 'number' ? graph.extra.version : 1,
    ...(graph.entry ? { entry_node: graph.entry } : {}),
    terminal_nodes: terminalNodes(graph),
  }).toString();
  const doc = readRunGraphYaml(skeleton);
  for (const node of graph.nodes) {
    addRunGraphNode(doc, { nodeId: node.id, kind: node.kind, recipe: node.recipe, maxVisits: node.maxVisits });
  }
  const serializedEdges: Array<Record<string, unknown>> = [];
  const outcomeGroups = new Map<string, Record<string, unknown>>();
  const firstOutcomeGroupByRoute = new Map<string, string>();
  const plainEdges = new Set<string>();
  graph.edges.forEach((edge) => {
    if (!edge.outcome) {
      const edgeKey = `${edge.from}\u0000${edge.to}`;
      if (plainEdges.has(edgeKey)) return;
      plainEdges.add(edgeKey);
      serializedEdges.push({ ...edge.extra, from: edge.from, to: edge.to });
      return;
    }
    const on = typeof edge.extra?.on === 'string' ? edge.extra.on : 'outcome';
    const routeKey = `${edge.from}:${on}`;
    const groupKey = edge.sourceMapIndex === undefined
      ? firstOutcomeGroupByRoute.get(routeKey) ?? `new:${routeKey}`
      : `source:${edge.sourceMapIndex}`;
    let group = outcomeGroups.get(groupKey);
    if (!group) {
      group = { ...edge.extra, from: edge.from, on, map: {} };
      outcomeGroups.set(groupKey, group);
      if (!firstOutcomeGroupByRoute.has(routeKey)) firstOutcomeGroupByRoute.set(routeKey, groupKey);
      serializedEdges.push(group);
    }
    (group.map as Record<string, string>)[edge.outcome] = edge.to;
  });
  for (const edge of graph.opaqueEdges ?? []) serializedEdges.splice(edge.index, 0, edge.value);
  doc.set('edges', doc.createNode(serializedEdges));
  // Fields the canvas does not edit go back on the same node/edge/root they were loaded from.
  for (const [key, value] of Object.entries(graph.extra ?? {})) if (!doc.has(key)) doc.set(key, doc.createNode(value));
  const nodeSeq = doc.get('nodes');
  graph.nodes.forEach((node, index) => {
    const map = isSeq(nodeSeq) ? nodeSeq.items[index] : undefined;
    if (isMap(map)) for (const [key, value] of Object.entries(node.extra ?? {})) if (!map.has(key)) map.set(key, doc.createNode(value));
  });
  return writeRunGraphYaml(doc);
}

/** Editor-side check. `kinds` = the palette vocabulary; omit to skip the kind check. */
export function validateGraph(graph: CanvasGraph, kinds?: readonly string[]): { ok: boolean; issues: CanvasIssue[] } {
  const issues: CanvasIssue[] = [];
  const push = (message: string, at: { nodeId?: string; edgeIndex?: number } = {}) => issues.push({ message, source: 'local', ...at });
  if (!GRAPH_ID_PATTERN.test(graph.graphId)) push('그래프 id 는 영문 소문자·숫자·- 만 쓸 수 있습니다');
  if (RESERVED_GRAPH_IDS.includes(graph.graphId)) push(`«${graph.graphId}» 는 예약된 그래프 id 입니다`);
  if (graph.nodes.length === 0) push('노드가 하나도 없습니다');
  const seen = new Map<string, number>();
  for (const node of graph.nodes) seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
  for (const node of graph.nodes) {
    if (!node.id.trim() || /\s/.test(node.id)) push('노드 id 는 비우거나 공백을 넣을 수 없습니다', { nodeId: node.id });
    if ((seen.get(node.id) ?? 0) > 1) push(`노드 id «${node.id}» 가 겹칩니다`, { nodeId: node.id });
    if (kinds && !kinds.includes(node.kind) && !(graph.source?.v2 && node.kind === 'extract' && (node.extra?.requires === 'gen-job.generate@1' || node.extra?.requires === 'generation.design@1' || node.extra?.requires === 'generation.video@1'))) push(`팔레트에 없는 kind 입니다: ${node.kind}`, { nodeId: node.id });
    if (!node.recipe.trim()) push('recipe 가 비었습니다', { nodeId: node.id });
    if (!Number.isInteger(node.maxVisits) || node.maxVisits < 1) push('max_visits 는 1 이상의 정수여야 합니다', { nodeId: node.id });
  }
  const known = new Set(graph.nodes.map((node) => node.id));
  graph.edges.forEach((edge, index) => {
    if (!known.has(edge.from)) push(`간선 출발 «${edge.from}» 은 없는 노드입니다`, { edgeIndex: index });
    if (!known.has(edge.to) && !(graph.source?.v2 && graph.terminals.includes(edge.to))) push(`간선 도착 «${edge.to}» 은 없는 노드입니다`, { edgeIndex: index, ...(known.has(edge.from) ? { nodeId: edge.from } : {}) });
  });
  for (const id of known) {
    const out = graph.edges.filter((edge) => edge.from === id);
    const plain = out.filter((edge) => !edge.outcome);
    if (plain.length > 1) push('조건 없는 간선은 노드마다 하나만 둘 수 있습니다 — 결과 이름을 붙이세요', { nodeId: id });
    if (plain.length > 0 && plain.length < out.length) push('조건 없는 간선과 결과 간선을 섞을 수 없습니다', { nodeId: id });
    const outcomes = out.filter((edge) => edge.outcome).map((edge) => edge.outcome);
    if (new Set(outcomes).size < outcomes.length) push('같은 결과 이름의 간선이 둘 이상입니다', { nodeId: id });
  }
  if (graph.nodes.length > 0) {
    if (!graph.entry || !known.has(graph.entry)) push('시작 노드를 정하세요');
    if (terminalNodes(graph).length === 0) push('끝 노드가 없습니다 — 노드를 골라 «끝 노드» 로 표시하세요');
  }
  return { ok: issues.length === 0, issues };
}

/** Attach loader errors (`<label>/nodes/<i>/…`, `<label>/edges/<i>/…`) to the node they name. */
export function mapServerIssues(yamlText: string, response: Pick<GraphValidationResponse, 'errors'>): CanvasIssue[] {
  let doc: { nodes?: Array<{ node_id?: unknown }>; edges?: Array<{ from?: unknown }> } = {};
  try { doc = (parseYaml(yamlText) ?? {}) as typeof doc; } catch { /* the server already reported the parse error */ }
  return response.errors.map((error) => {
    const node = /\/nodes\/(\d+)/.exec(error.path ?? '');
    const edge = /\/edges\/(\d+)/.exec(error.path ?? '');
    const id = node ? doc.nodes?.[Number(node[1])]?.node_id : edge ? doc.edges?.[Number(edge[1])]?.from : undefined;
    return { message: error.message, source: 'server' as const, ...(typeof id === 'string' ? { nodeId: id } : {}) };
  });
}

/** CANVAS-LAYOUT-FILE — the `<graph>.layout.yaml` text for the current canvas. Node coordinates come from
 *  the canvas; w/collapsed, groups, notes and viewport carry over from the loaded sidecar. The `graph:` binding
 *  is kept as loaded — the server re-stamps it with the saved graph's irHash. */
export function layoutToYaml(graph: CanvasGraph): string {
  const loaded = graph.layout?.nodes ?? {};
  const nodes = Object.fromEntries(graph.nodes.map(({ id, x, y }) => {
    const { w, collapsed } = loaded[id] ?? {};
    return [id, { x, y, ...(w === undefined ? {} : { w }), ...(collapsed === undefined ? {} : { collapsed }) }];
  }));
  return stringifyGraphLayoutYaml({ ...(graph.layout ?? { apiVersion: GRAPH_LAYOUT_API_VERSION }), nodes });
}

/** Load an existing graph (core or mine) onto the canvas. Positions follow the edge order from the entry;
 *  a layout sidecar (graph-layout/v1) overrides them per node id — ids it does not know keep the auto position. */
export function fromYaml(text: string, layoutSource?: string): CanvasGraph {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('그래프 YAML 최상위가 맵이 아닙니다');
  const v2 = raw.apiVersion === 'elanous.dev/graph/v2';
  const nodes = (Array.isArray(raw.nodes) ? raw.nodes : []).flatMap((entry): CanvasNode[] => {
    const n = entry as Record<string, unknown> | null;
    const id = v2 ? n?.id : n?.node_id;
    if (!n || typeof id !== 'string') return [];
    return [{
      id,
      kind: typeof (v2 ? n.type : n.kind) === 'string' ? (v2 ? n.type : n.kind) as string : '',
      recipe: typeof n.recipe === 'string' ? n.recipe : v2 ? 'none' : '',
      maxVisits: typeof n.max_visits === 'number' ? n.max_visits : 1,
      x: 0, y: 0,
      ...extrasOf(n, v2 ? ['id', 'type', 'recipe', 'max_visits'] : ['node_id', 'kind', 'recipe', 'max_visits']),
    }];
  });
  const opaqueEdges: NonNullable<CanvasGraph['opaqueEdges']> = [];
  const edges = (Array.isArray(raw.edges) ? raw.edges : []).flatMap((entry, sourceMapIndex): CanvasEdge[] => {
    const e = entry as Record<string, unknown> | null;
    if (!e || typeof e.from !== 'string') return [];
    if (typeof e.to === 'string') return [{ from: e.from, to: e.to, outcome: '', ...extrasOf(e, ['from', 'to']) }];
    if (e.map && typeof e.map === 'object') {
      return Object.entries(e.map as Record<string, unknown>)
        .filter((pair): pair is [string, string] => typeof pair[1] === 'string')
        .map(([outcome, to]) => ({ from: e.from as string, to, outcome, sourceMapIndex, ...extrasOf(e, ['from', 'map', ...(e.on === OUTCOME_ON ? ['on'] : [])]) }));
    }
    if (typeof e.on === 'string') opaqueEdges.push({ index: sourceMapIndex, value: e });
    return [];
  });
  const declaredEntry = v2 ? raw.entry : raw.entry_node;
  const entry = typeof declaredEntry === 'string' ? declaredEntry : nodes[0]?.id ?? null;
  // GRAPH-EDGE-TIDY — layered layout ranked by forward edges only (a skip branch gets its own lane).
  placeNodes(nodes, edges, entry, 'horizontal');
  const layout = layoutSource === undefined ? undefined : parseGraphLayoutYaml(layoutSource);
  if (layout) {
    for (const node of nodes) {
      const position = layout.nodes[node.id];
      if (position) { node.x = position.x; node.y = position.y; }
    }
  }
  const known = new Set(nodes.map((node) => node.id));
  const terminals = (Array.isArray(v2 ? raw.terminal : raw.terminal_nodes) ? (v2 ? raw.terminal : raw.terminal_nodes) as unknown[] : []).filter((id): id is string => typeof id === 'string' && (v2 || known.has(id)));
  const graph: CanvasGraph = {
    graphId: typeof raw.graph_id === 'string' ? raw.graph_id
      : v2 && typeof (raw.graph as { id?: unknown } | null)?.id === 'string' ? (raw.graph as { id: string }).id : 'my-graph',
    entry, terminals, nodes, edges,
    ...(opaqueEdges.length ? { opaqueEdges } : {}),
    ...extrasOf(raw, ['graph_id', 'entry_node', 'terminal_nodes', 'nodes', 'edges']),
    ...(layout ? { layout } : {}),
  };
  return { ...graph, source: { yaml: text, semantic: semanticSnapshot(graph), ...(v2 ? { v2 } : {}) } };
}

/** Card box the canvas lays out and routes with (GraphCanvasEditor fixes the card width to this). */
export const CANVAS_NODE_SIZE = { width: 180, height: 72 } as const;
/** Edge label text on the canvas — `fail` reads as «실패 시». */
export function canvasOutcomeLabel(outcome: string): string {
  return outcome === 'fail' ? '실패 시' : outcome;
}

function placeNodes(nodes: CanvasNode[], edges: readonly CanvasEdge[], entry: string | null, flow: CanvasFlow, lineLength?: number): void {
  const positions = layeredPositions(nodes.map((node) => ({ id: node.id, ...CANVAS_NODE_SIZE })), edges,
    { entry, flow, rename: canvasOutcomeLabel, ...(lineLength !== undefined ? { lineLength } : {}) });
  for (const node of nodes) {
    const at = positions.get(node.id);
    if (at) { node.x = at.x; node.y = at.y; }
  }
}

/** Re-run the layered layout (the canvas calls it on load, on a width change and after each wizard turn until a
 *  card is dragged). `lineLength` = flow px available along the reading direction at the zoom the canvas keeps; a
 *  longer chain wraps onto the next line instead of shrinking. */
export function autoLayoutToFit(graph: CanvasGraph, flow: CanvasFlow, lineLength: number | undefined): CanvasGraph {
  const nodes = graph.nodes.map((node) => ({ ...node }));
  placeNodes(nodes, graph.edges, graph.entry, flow, lineLength);
  return { ...graph, nodes };
}

/** One-line layered layout (no wrap) — kept for callers that do not know the canvas size. */
export function autoLayout(graph: CanvasGraph, flow: CanvasFlow = 'horizontal'): CanvasGraph {
  return autoLayoutToFit(graph, flow, undefined);
}

function extrasOf(source: Record<string, unknown>, known: readonly string[]): { extra?: Record<string, unknown> } {
  const extra = Object.fromEntries(Object.entries(source).filter(([key]) => !known.includes(key)));
  return Object.keys(extra).length > 0 ? { extra } : {};
}

/** CGE-UNITS — 유닛 두 보기의 모델 부분. 유닛은 노드의 `group:` 꼬리표에서 온다(라이브 런 페이지가 읽는 것과
 *  같은 꼬리표) — 접고 펼치는 판단은 graph-groups 의 collapseGroups 에 위임한다(같은 부품, 다시 만들지 않는다). */

/** Unit names in first-declared order — a graph without `group:` tags has none. */
export function canvasUnitNames(graph: CanvasGraph): string[] {
  return groupNames(canvasToGrouped(graph));
}

/** node id → unit name, only for nodes carrying a non-empty `group:` tag. */
export function canvasUnitOf(graph: CanvasGraph): Map<string, string> {
  return groupOf(canvasToGrouped(graph));
}

/** The graph with every unit in `collapsed` folded into one node — a VIEW: the source graph is left as it is, and with
 *  nothing folded it is the very same object (the integrated view edits the real graph). */
export function collapseCanvasUnits(graph: CanvasGraph, collapsed: ReadonlySet<string>): CanvasGraph {
  if (collapsed.size === 0) return graph;
  return groupedToCanvas(collapseGroups(canvasToGrouped(graph), collapsed).graph, graph);
}

/** Canvas shape → the shared run-graph shape graph-groups reads (per-outcome edges of one source merge back into one
 *  `on: outcome` map edge). */
function canvasToGrouped(graph: CanvasGraph): GroupedRunGraph {
  const edges: GroupedRunGraph['edges'] = [];
  const maps = new Map<string, Record<string, string>>();
  for (const edge of graph.edges) {
    if (!edge.outcome) { edges.push({ from: edge.from, to: edge.to }); continue; }
    const map = maps.get(edge.from);
    if (map) map[edge.outcome] = edge.to;
    else {
      const fresh = { [edge.outcome]: edge.to };
      maps.set(edge.from, fresh);
      edges.push({ from: edge.from, on: OUTCOME_ON, map: fresh });
    }
  }
  return {
    id: graph.graphId || 'canvas',
    source: 'mine',
    editable: true,
    entry_node: graph.entry ?? '',
    terminal_nodes: graph.terminals,
    nodes: graph.nodes.map((node) => {
      const tag = unitTagOf(node);
      return { node_id: node.id, kind: node.kind, recipe: node.recipe, max_visits: node.maxVisits, ...(tag !== null ? { group: tag } : {}) };
    }),
    edges,
  };
}

/** The `group:` tag trimmed the way groupOf reads it — `group: ''` counts as no unit. */
function unitTagOf(node: CanvasNode): string | null {
  const tag = typeof node.extra?.group === 'string' ? node.extra.group.trim() : '';
  return tag ? tag : null;
}

/** Shared run-graph shape (already collapsed) → canvas shape, carrying the source positions over — a folded unit starts
 *  at its members' centroid until the canvas re-lays the view out. */
function groupedToCanvas(view: GroupedRunGraph, source: CanvasGraph): CanvasGraph {
  const membersByUnit = new Map<string, CanvasNode[]>();
  for (const node of source.nodes) {
    const tag = unitTagOf(node);
    if (tag !== null) membersByUnit.set(tag, [...(membersByUnit.get(tag) ?? []), node]);
  }
  const at = new Map(source.nodes.map((node) => [node.id, node]));
  const nodes: CanvasNode[] = view.nodes.map((node) => {
    const members = isGroupNodeId(node.node_id) ? membersByUnit.get(node.node_id.slice(GROUP_NODE_PREFIX.length)) ?? [] : [];
    const x = members.length > 0 ? members.reduce((sum, member) => sum + member.x, 0) / members.length : (at.get(node.node_id)?.x ?? 0);
    const y = members.length > 0 ? members.reduce((sum, member) => sum + member.y, 0) / members.length : (at.get(node.node_id)?.y ?? 0);
    return { id: node.node_id, kind: node.kind, recipe: node.recipe, maxVisits: node.max_visits, x, y };
  });
  const edges: CanvasEdge[] = view.edges.flatMap((edge) => 'map' in edge && edge.map
    ? Object.entries(edge.map).map(([outcome, to]) => ({ from: edge.from, to, outcome }))
    : [{ from: edge.from, to: edge.to ?? '', outcome: '' }]);
  return { graphId: source.graphId, entry: view.entry_node || null, terminals: view.terminal_nodes, nodes, edges };
}

/** CANVAS-NODE-BODY-BRAIN — the inspector's «몸·두뇌» fold for a v2 canvas node (its `with:` lives in `extra`, so it
 *  round-trips through toYaml/fromYaml untouched). Node → Elan → policy; an Auto brain shows the pace router's answer. */
export function canvasNodeBodyBrain(node: CanvasNode, ctx: { elan?: ElanPortsLike | null; policy?: BodyBrainPolicy | null; routed?: RoutedBrain | null } = {}): NodeBodyBrainView {
  return resolveNodeBodyBrain({ node: node.extra ?? {}, ...ctx });
}

/** CANVAS-NODE-BODY-BRAIN — write the person's pick into the node's `with:` (Auto = key removed · empty `with:` dropped). */
export function setCanvasNodeBodyBrain(graph: CanvasGraph, id: string, choice: BodyBrainChoice): CanvasGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.id !== id) return node;
      const extra = setNodeBodyBrain({ ...(node.extra ?? {}) }, choice);
      const out: CanvasNode = { ...node, extra };
      if (!Object.keys(extra).length) delete out.extra;
      return out;
    }),
  };
}
