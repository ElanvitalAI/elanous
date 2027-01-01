import { selectNextEdge, withGrowth, type CapabilityAvailability, type GraphEdgeChoice } from '../graph-runner/runner.js';
import type { GraphGrowth } from '../graph-runner/graph-grow.js';
import type { GraphEdgeSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';

/** Synthetic component result supplied to the simulator; no node executor or external effect is run. */
export interface GraphEngineSimExit {
  readonly nodeId: string;
  readonly outcome: 'success' | 'failure' | 'missing' | 'stuck' | 'budget-exceeded' | (string & {});
}

export interface GraphEngineSimObservation {
  readonly from: string;
  readonly outcome: string;
  readonly to?: string;
  /** GRAPH-WHEN-EVAL: how the production selector chose (`edge` = node has no `when` edge). */
  readonly via: GraphEdgeChoice['via'];
  readonly condition?: string;
  readonly growthApplied: boolean;
  readonly sourceGraphUnchanged: boolean;
}

/**
 * GRAPH-ENGINE-SIM: inject only a component's exit label and run the production graph-growth and
 * edge-selector functions. This is a selector device, not a simulated executor or live graph run.
 */
export function simGraphEngineSelection(input: {
  graph: GraphTemplateSpec;
  exit: GraphEngineSimExit;
  growth?: GraphGrowth;
  /** Condition state the selector reads for `when` edges (graph input keys ⊕ declared outputs). */
  state?: Readonly<Record<string, unknown>>;
  availableCapabilities?: CapabilityAvailability;
}): GraphEngineSimObservation {
  const sourceEdges = input.graph.edges;
  const graph = input.growth ? withGrowth(input.graph, [input.growth]) : input.graph;
  const isSuccess = input.exit.outcome === 'success';
  const choice = selectNextEdge(graph.edges, input.exit.nodeId, isSuccess ? 'ok' : 'fail', input.exit.outcome, input.state, input.availableCapabilities);
  const to = choice.to;
  return {
    from: input.exit.nodeId,
    outcome: input.exit.outcome,
    ...(to === undefined ? {} : { to }),
    via: choice.via,
    ...(choice.condition === undefined ? {} : { condition: choice.condition }),
    growthApplied: graph !== input.graph,
    sourceGraphUnchanged: input.graph.edges === sourceEdges,
  };
}

/** Small receipt useful to command-line and test consumers. */
export function renderGraphEngineSim(observation: GraphEngineSimObservation): string {
  return `${observation.from} --${observation.outcome}--> ${observation.to ?? '(no edge)'} · growth=${observation.growthApplied ? 'applied' : 'none'} · source-unchanged=${observation.sourceGraphUnchanged}`;
}

/** Keep the production selector's accepted edge shape visible to device authors. */
export type GraphEngineSimEdges = readonly GraphEdgeSpec[];
