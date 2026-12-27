import { stringify as stringifyYaml } from 'yaml';
import { graphDocument } from '../../graph-v2/graph-document.js';
import { WORLD_NODE_HANDLER } from './harness-body-world.js';

export interface GraphDoc {
  graph_id: string;
  terminal_nodes: string[];
  supervisors?: { ref: string; role: string; scope?: string; authority?: string[] }[];
  nodes: Record<string, unknown>[];
  edges: Record<string, unknown>[];
}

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
