import { parse } from 'yaml';
import { layoutGraph, projectSupervisedGraph, type GraphEdge, type GraphLayout } from './workflow-graph-layout';

export type CanvasPort = 'body' | 'brain' | 'browser' | 'skills' | 'secrets';
export interface CanvasGraphSource {
  nodes: ReadonlyArray<Record<string, unknown>>;
  edges?: ReadonlyArray<Record<string, unknown>>;
  apiVersion?: string;
  terminal?: readonly string[];
}
export interface CanvasAgentInput {
  yaml: string;
  graphs: Readonly<Record<string, CanvasGraphSource>>;
  units?: Readonly<Record<string, CanvasGraphSource>>;
  expanded?: readonly string[];
  scopedExpansion?: { agent: boolean; units: readonly string[] };
}
export interface CanvasAgentView {
  id: string;
  name: string;
  ports: readonly CanvasPort[];
  /** True only when agent.yaml supervises at least one graph — no graph = a card without an expand control (E1). */
  expandable: boolean;
  graphs: Array<{ id: string; nodes: GraphLayout['nodes']; edges: GraphEdge[]; units: Array<{ id: string; nodes: GraphLayout['nodes']; edges: GraphEdge[] }> }>;
  missing: string[];
}

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export const canvasUnitKey = (agent: string, graph: string, node: string): string => JSON.stringify([agent, graph, node]);

/** Project agent.yaml without exposing resource or secret values. */
export function canvasViewAdapter(input: CanvasAgentInput): CanvasAgentView | null {
  let agent: Record<string, unknown> | null;
  try { agent = object(parse(input.yaml)); } catch { return null; }
  if (!agent || agent.apiVersion !== 'elanous/loop-agent@3') return null;
  const identity = object(agent.identity);
  const id = identity?.id;
  if (typeof id !== 'string' || !id.trim()) return null;
  const card = object(agent.card);
  const manifest = object(agent.manifest);
  const name = typeof card?.name === 'string' ? card.name : typeof manifest?.name === 'string' ? manifest.name : id;
  const expanded = new Set(input.expanded ?? []);
  const missing: string[] = [];
  const graphs: CanvasAgentView['graphs'] = [];
  const declarations = Array.isArray(agent.supervises) ? agent.supervises : [];
  const expandable = declarations.some(row => { const graphId = object(row)?.graph; return typeof graphId === 'string' && graphId.length > 0; });
  if (input.scopedExpansion ? input.scopedExpansion.agent : expanded.has(id)) for (const row of declarations) {
    const graphId = object(row)?.graph;
    if (typeof graphId !== 'string' || !graphId) continue;
    const graph = input.graphs[graphId];
    if (!graph) { missing.push(graphId); continue; }
    const projection = layoutGraph(projectSupervisedGraph(graphId, graph));
    const units: CanvasAgentView['graphs'][number]['units'] = [];
    for (const node of graph.nodes) {
      const nodeId = typeof node.node_id === 'string' ? node.node_id : node.id;
      const call = typeof node.call === 'string' ? node.call : object(node.call)?.unit;
      if (typeof nodeId !== 'string' || typeof call !== 'string') continue;
      const isExpanded = input.scopedExpansion ? input.scopedExpansion.units.includes(canvasUnitKey(id, graphId, nodeId)) : expanded.has(nodeId);
      if (!isExpanded) continue;
      const unit = input.units?.[call];
      if (!unit) { missing.push(call); continue; }
      units.push({ id: nodeId, ...layoutGraph(projectSupervisedGraph(call, unit)) });
    }
    graphs.push({ id: graphId, ...projection, units });
  }
  return { id, name, ports: ['body', 'brain', 'browser', 'skills', 'secrets'], expandable, graphs, missing };
}
