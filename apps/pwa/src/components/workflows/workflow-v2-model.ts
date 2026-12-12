// CANVAS-WF-TO-V2 (WORKFLOW-CANVAS §5 · M0) — the /workflows editor's canvas model for graph.yaml v2.
//
// The YAML is canon. This model reads a v2 graph (`apiVersion: elanous.dev/graph/v2`) into what the existing editor draws
// (WorkflowGraph · WorkflowNodeEditor · RunGraphView reuse `GraphLayout`), and saves back as two texts:
//   - the graph YAML — byte-identical unless the graph itself was edited (moving a node never touches it);
//   - the layout sidecar `<graph>.layout.yaml` (`apiVersion: elanous.dev/graph-layout/v1` · `nodes: {<id>: {x, y}}`) —
//     visual only, outside the graph version hash. Unknown sidecar keys (groups · notes · viewport · …) are kept as loaded.
// Triggers are not nodes: `loop.trigger` (cron · events · condition) and the trigger-registry rows naming this graph are the
// entry rail beside the canvas. A v1 graph (`graph_id` · `entry_node`) opens read-only with a «convert» hint — no silent
// rewrite. A wf DAG workflow (`name` · `depends_on`) is neither and keeps the existing editor path.
// Pure: no React, no window (static export) — the shared `yaml` package only.

import { parse as parseYaml } from 'yaml';
import { GRAPH_LAYOUT_API_VERSION, parseGraphLayoutYaml, stringifyGraphLayoutYaml, type GraphLayoutFile, type GraphLayoutNode } from '../../../../../src/graph-v2/layout-file';
import { layoutGraph, type GraphLayout, type GraphNode } from './workflow-graph-layout';

export const GRAPH_V2_API_VERSION = 'elanous.dev/graph/v2';
export { GRAPH_LAYOUT_API_VERSION };

export type WorkflowGraphForm = 'v2' | 'v1' | 'workflow';

export interface EntryRailRow { label: string; detail: string }
/** A trigger-registry row (graphs/triggers · src/loops/trigger-registry.ts) as the canvas sees it. */
export interface TriggerRegistryRowLike { id?: string; graph?: string; cron?: string; events?: unknown; on?: unknown; condition?: unknown }

export interface V2CanvasNode { id: string; label: string; type: string }
export interface V2CanvasEdge { source: string; target: string; outcome: string }
export interface V2LayoutFile {
  graph: string;
  nodes: Record<string, GraphLayoutNode>;
  /** Sidecar keys this model does not edit (groups · notes · viewport), written back as loaded. */
  extra: Record<string, unknown>;
}
export interface V2CanvasModel {
  /** v2 = editable through the layout · v1 = drawn read-only with the convert hint (no save). */
  form: 'v2' | 'v1';
  readOnly: boolean;
  hint: string;
  graphId: string;
  entry: string;
  terminals: string[];
  nodes: V2CanvasNode[];
  edges: V2CanvasEdge[];
  entryRail: EntryRailRow[];
  layout: V2LayoutFile;
  /** The graph text exactly as opened — what `saveV2Canvas` writes back when only positions moved. */
  sourceYaml: string;
}

export const V1_CONVERT_HINT = 'v1 그래프 — 읽기 전용입니다. 편집하려면 먼저 v2 로 «변환» 하세요 (원본은 바뀌지 않습니다).';

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Which editor path a parsed document takes. */
export function workflowGraphForm(doc: unknown): WorkflowGraphForm {
  const root = record(doc);
  if (!root) return 'workflow';
  if (root.apiVersion === GRAPH_V2_API_VERSION) return 'v2';
  if (typeof root.apiVersion === 'string' && /\/graph\/v1$/u.test(root.apiVersion)) return 'v1';
  if (typeof root.graph_id === 'string' && typeof root.entry_node === 'string') return 'v1';
  return 'workflow';
}

function list(value: unknown): string[] {
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : [];
}

/** Rail rows for one trigger declaration (`loop.trigger` or a registry row). */
function triggerRows(trigger: Record<string, unknown>, label?: string): EntryRailRow[] {
  const rows: EntryRailRow[] = [];
  if (typeof trigger.cron === 'string' && trigger.cron.trim()) rows.push({ label: label ?? 'cron', detail: trigger.cron.trim() });
  for (const event of [...list(trigger.events), ...list(record(trigger.on)?.event)]) rows.push({ label: label ?? 'event', detail: event });
  const condition = record(trigger.condition);
  if (condition) {
    const predicate = record(condition.predicate);
    const name = typeof predicate?.name === 'string' ? predicate.name : typeof predicate?.kind === 'string' ? predicate.kind : '';
    rows.push({ label: label ?? 'condition', detail: name });
  }
  if (rows.length === 0 && label) rows.push({ label, detail: '' });
  return rows;
}

/** The entry rail of a v2 graph: its own `loop.trigger` ⊕ registry rows that name it. Never canvas nodes. */
export function v2EntryRail(doc: unknown, registry: readonly TriggerRegistryRowLike[] = []): EntryRailRow[] {
  const root = record(doc);
  if (!root) return [];
  const graphId = typeof record(root.graph)?.id === 'string' ? record(root.graph)!.id as string : '';
  const own = record(record(root.loop)?.trigger);
  const rows = own ? triggerRows(own) : [];
  for (const row of registry) {
    const r = record(row);
    if (!r || !graphId || r.graph !== graphId) continue;
    rows.push(...triggerRows(r, typeof r.id === 'string' && r.id ? r.id : undefined));
  }
  return rows;
}

/** Read a layout sidecar through the one graph-layout/v1 reader (src/graph-v2/layout-file.ts). Empty / absent = no stored
 *  positions. Throws on a document that is not a graph layout. groups · notes · viewport ride along in `extra`. */
export function parseV2Layout(text: string | null | undefined, graphId: string): V2LayoutFile {
  if (!text || !text.trim()) return { graph: graphId, nodes: {}, extra: {} };
  let parsed: GraphLayoutFile;
  try { parsed = parseGraphLayoutYaml(text); }
  catch (error) { throw new Error(`레이아웃 파일이 graph-layout/v1 이 아닙니다 — ${error instanceof Error ? error.message : String(error)}`); }
  const extra: Record<string, unknown> = {
    ...(parsed.groups ? { groups: parsed.groups } : {}),
    ...(parsed.notes ? { notes: parsed.notes } : {}),
    ...(parsed.viewport ? { viewport: parsed.viewport } : {}),
  };
  return { graph: parsed.graph ?? graphId, nodes: { ...parsed.nodes }, extra };
}

/** Write the sidecar through the same module (apiVersion first · node ids in graph order). */
export function stringifyV2Layout(layout: V2LayoutFile, order: readonly string[] = []): string {
  return stringifyGraphLayoutYaml({
    apiVersion: GRAPH_LAYOUT_API_VERSION,
    graph: layout.graph,
    nodes: layout.nodes,
    ...(layout.extra as Pick<GraphLayoutFile, 'groups' | 'notes' | 'viewport'>),
  }, order);
}

/** Open a graph text for the /workflows editor: v2 → canvas model · v1 → the same picture, read-only, with the convert hint.
 *  A wf DAG workflow (or text that is not a mapping) → null: the existing editor path. */
export function openWorkflowGraph(
  yamlText: string,
  opts: { layoutYaml?: string | null; registry?: readonly TriggerRegistryRowLike[] } = {},
): V2CanvasModel | null {
  let doc: unknown;
  try { doc = parseYaml(yamlText); } catch { return null; }
  const form = workflowGraphForm(doc);
  const root = record(doc);
  if (!root || form === 'workflow') return null;
  const v2 = form === 'v2';
  const graphId = v2
    ? typeof record(root.graph)?.id === 'string' ? record(root.graph)!.id as string : ''
    : typeof root.graph_id === 'string' ? root.graph_id : '';
  const nodes: V2CanvasNode[] = (Array.isArray(root.nodes) ? root.nodes : []).flatMap((entry) => {
    const node = record(entry);
    const id = node?.[v2 ? 'id' : 'node_id'];
    if (!node || typeof id !== 'string' || !id) return [];
    const kind = node[v2 ? 'type' : 'kind'];
    const type = typeof kind === 'string' ? kind : typeof node.call === 'string' ? 'subgraph' : '';
    return [{ id, label: typeof node.label === 'string' && node.label ? node.label : id, type }];
  });
  const ids = new Set(nodes.map((node) => node.id));
  const edges: V2CanvasEdge[] = [];
  for (const entry of Array.isArray(root.edges) ? root.edges : []) {
    const edge = record(entry);
    if (!edge || typeof edge.from !== 'string' || !ids.has(edge.from)) continue;
    if (typeof edge.to === 'string' && ids.has(edge.to)) edges.push({ source: edge.from, target: edge.to, outcome: typeof edge.on === 'string' && edge.on !== 'outcome' ? edge.on : '' });
    for (const [outcome, target] of Object.entries(record(edge.map) ?? {})) {
      // Terminals (done · failed …) are graph ends, not cards; a self-loop (rework) is kept in the model.
      if (typeof target === 'string' && ids.has(target)) edges.push({ source: edge.from, target, outcome });
    }
  }
  const entryNode = v2 ? root.entry : root.entry_node;
  return {
    form: v2 ? 'v2' : 'v1',
    readOnly: !v2,
    hint: v2 ? '' : V1_CONVERT_HINT,
    graphId,
    entry: typeof entryNode === 'string' ? entryNode : nodes[0]?.id ?? '',
    terminals: list(v2 ? root.terminal : root.terminal_nodes),
    nodes,
    edges,
    entryRail: v2 ? v2EntryRail(root, opts.registry) : [],
    layout: parseV2Layout(opts.layoutYaml, graphId),
    sourceYaml: yamlText,
  };
}

/** A v2 node type → the card colour family the editor already has (badge text stays the real type). Unknown = grey. */
const V2_TYPE_VARIANT: Readonly<Record<string, GraphNode['variant']>> = {
  prompt: 'prompt', agent: 'prompt', judge: 'prompt', llm: 'prompt',
  classify: 'classify', extract: 'extract', decision: 'switch', gate: 'if',
  hitl: 'approval', human: 'approval', approval: 'approval',
  code: 'bash', bash: 'bash', tool: 'http', capability: 'http', http: 'http',
  skill: 'skill', subgraph: 'iteration', map: 'iteration', template: 'template', memory: 'set',
};
export function v2Variant(type: string): GraphNode['variant'] {
  return V2_TYPE_VARIANT[type] ?? 'unknown';
}

/** What the existing editor draws: auto-placement (same dagre helper as the wf DAG) overlaid by the sidecar's positions. */
export function v2GraphLayout(model: V2CanvasModel): GraphLayout {
  const graphNodes: GraphNode[] = model.nodes.map((node) => ({
    id: node.id,
    variant: v2Variant(node.type),
    badge: node.type || 'node',
    label: node.label,
    preview: node.id === model.entry ? 'entry' : '',
    hasWhen: false,
    hasToolPolicy: false,
  }));
  const seen = new Set<string>();
  const graphEdges = model.edges.flatMap((edge) => {
    const id = `${edge.source}->${edge.target}`;
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, source: edge.source, target: edge.target }];
  });
  // Placement ignores self-loops (a rework back to itself says nothing about rank); the drawn edges keep them.
  const base = layoutGraph({ nodes: graphNodes, edges: graphEdges.filter((edge) => edge.source !== edge.target), direction: 'LR' });
  let maxRight = 0;
  let maxBottom = 0;
  const nodes = base.nodes.map((node) => {
    const position = model.layout.nodes[node.id] ?? node.position;
    maxRight = Math.max(maxRight, position.x + node.width);
    maxBottom = Math.max(maxBottom, position.y + node.height);
    return { ...node, position };
  });
  return { nodes, edges: graphEdges, bounds: { width: maxRight, height: maxBottom } };
}

/** Move one node: only the layout changes. A read-only (v1) model, an unknown id or a non-finite position leaves the model as it was. */
export function moveV2Node(model: V2CanvasModel, id: string, position: { x: number; y: number }): V2CanvasModel {
  if (model.readOnly || !model.nodes.some((node) => node.id === id) || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return model;
  return { ...model, layout: { ...model.layout, nodes: { ...model.layout.nodes, [id]: { ...model.layout.nodes[id], x: position.x, y: position.y } } } };
}

/** ReactFlow node changes → the next model. Every position change moves the node (it follows the pointer while dragging);
 *  `settled` = a drag ended (`dragging: false`) — only then is the layout sidecar handed to the editor. */
export function applyV2NodeChanges(
  model: V2CanvasModel,
  changes: ReadonlyArray<{ type: string; id?: string; position?: { x: number; y: number }; dragging?: boolean }>,
): { model: V2CanvasModel; settled: boolean } {
  let next = model;
  let settled = false;
  for (const change of changes) {
    if (change.type !== 'position' || !change.id || !change.position) continue;
    next = moveV2Node(next, change.id, change.position);
    if (change.dragging === false) settled = true;
  }
  return { model: next, settled };
}

/** Save = the graph text as opened (no rewrite) ⊕ the layout sidecar. */
export function saveV2Canvas(model: V2CanvasModel): { graphYaml: string; layoutYaml: string } {
  if (model.readOnly) throw new Error(model.hint || V1_CONVERT_HINT);
  return { graphYaml: model.sourceYaml, layoutYaml: stringifyV2Layout(model.layout, model.nodes.map((node) => node.id)) };
}
