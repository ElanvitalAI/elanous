// ARG-GATE-GUARD (대표 12-22): a run may grow, skip and rewire its own graph (arg-supervisor.ts), so a gate drawn in the YAML proves
// nothing by itself. A graph declares which nodes sit behind which gates; the runner reads what actually ran, right before such a node
// starts. One check at the door holds for every way the graph can change — a new way to edit the graph cannot open a path around it.
import type { GraphGateSpec, GraphNodeSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import { lastJsonObject } from './runner-primitives.js';

export interface GateRecord {
  readonly nodeId: string; readonly kind?: string; readonly ok: boolean; readonly executed: boolean;
  readonly output?: unknown; readonly waiver?: unknown; readonly invalidatedByEvent?: string;
}

/** Nodes that only read or decide. Anything else may have changed the work, so gates passed before it no longer count. */
const READS_ONLY = new Set(['gate', 'judge', 'observe', 'decision', 'classify', 'hitl']);
const PASSED = new Set(['ok', 'pass']);

/** A copy of the guarded node (same recipe or same unit) is the same door under another name. */
function guards(gate: GraphGateSpec, node: GraphNodeSpec, graph: GraphTemplateSpec): boolean {
  if (gate.before === node.nodeId) return true;
  const door = graph.nodes.find(item => item.nodeId === gate.before);
  return !!door && ((node.recipe !== 'none' && door.recipe === node.recipe) || (!!node.call && JSON.stringify(door.call) === JSON.stringify(node.call)));
}

/** Why this node may not start, or undefined. Each gate's latest result must be a pass, with no work done after it. */
export function gateGap(graph: GraphTemplateSpec, node: GraphNodeSpec, records: readonly GateRecord[]): string | undefined {
  const need = new Set((graph.gates ?? []).filter(gate => guards(gate, node, graph)).flatMap(gate => gate.mustPass));
  if (!need.size) return undefined;
  const refuse = (why: string): string => `gate-guard: ${node.nodeId} may not start — ${why}`;
  const never = [...need].filter(id => !records.some(record => record.nodeId === id));
  if (never.length) return refuse(`${never.join(', ')} never ran`);
  for (let i = records.length - 1; i >= 0 && need.size; i--) {
    const record = records[i]!;
    if (need.delete(record.nodeId)) {
      const outcome = lastJsonObject(record.output)?.outcome;
      if (!record.ok || !record.executed || record.waiver || record.invalidatedByEvent || (outcome !== undefined && !PASSED.has(String(outcome))))
        return refuse(`${record.nodeId} did not pass`);
    } else if (!(graph.gates ?? []).some(gate => gate.mustPass.includes(record.nodeId)) && !READS_ONLY.has(record.kind ?? '')) {
      return refuse(`${record.nodeId} ran after ${[...need].join(', ')}`);
    }
  }
  return undefined;
}
