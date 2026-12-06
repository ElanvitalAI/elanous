// RUNNER-SPLIT-RESUME (0.4.12 P1 · G5 mechanical split from src/graph-runner/runner.ts):
// Release/run recipe snapshot pin verification, gate triage evidence check, and run-local
// graph reconstruction (`withGrowth`, `subscriptionAppendNodeOrder`, `withSubscriptionGraphAppends`,
// `withAdaptiveGraphEdges`) extracted with zero behavior change.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import type { GraphGrowth } from '../graph-grow.js';
import type { GraphSubgraphAppendProposal } from '../graph-subscriptions.js';
import { KNOWN_ISSUE_ROUTE, T6_WAIVER_DOCUMENT_SHA, T6_WAIVER_TABLE_SHA } from '../release-known-issue-waiver.js';
import type { GraphRunState } from '../runner-types.js';

/** Reject a checkout whose saved release graph or recipes differ, including before an injected graph runner is called. */
export function verifyReleaseRecipeSnapshot(commandRoot: string, snapshot?: { graphSha: string; recipesSha: string }): void {
  if (!snapshot) throw new Error('release recipe snapshot missing — cannot pin command source');
  const cutGraph = join(commandRoot, 'graphs', 'release', 'release-loop.yaml');
  const cutRecipes = join(commandRoot, 'graphs', 'release', 'recipes.yaml');
  const hashFile = (file: string): string => {
    try { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
    catch { throw new Error(`release recipe source missing in cut checkout: ${file}`); }
  };
  if (hashFile(cutGraph) !== snapshot.graphSha || hashFile(cutRecipes) !== snapshot.recipesSha) {
    throw new Error('release recipe source differs from the saved graph snapshot at cut tip');
  }
}

/** GRAPH-RECIPE-PIN-FU — the general start/resume pin contract behind the
 *  release-only `verifyReleaseRecipeSnapshot` above: a run may execute nodes
 *  only when the graph and recipes editions hash-match the ones pinned at run
 *  start. Returns the ledger-ready mismatch (reason + current hashes) or
 *  undefined when the editions are identical. */
export function graphRecipePinMismatch(
  graphSource: string,
  recipeSource: string,
  pin: { graphSha: string; recipesSha: string },
): { reason: string; graphSha: string; recipesSha: string } | undefined {
  const graphSha = createHash('sha256').update(graphSource).digest('hex');
  const recipesSha = createHash('sha256').update(recipeSource).digest('hex');
  if (graphSha === pin.graphSha && recipesSha === pin.recipesSha) return undefined;
  const changed: string[] = [];
  if (graphSha !== pin.graphSha) changed.push('graph');
  if (recipesSha !== pin.recipesSha) changed.push('recipes');
  return { reason: `graph/recipes pin mismatch: ${changed.join('+')} edition differs from run start`, graphSha, recipesSha };
}

export function hasActionableGateTriageEvidence(value: Record<string, unknown> | undefined): value is Record<string, unknown> {
  const introduced = value?.introduced;
  return typeof value?.classification === 'string' &&
    ['unmeasured', 'load', 'env', 'regression', 'clean', 'exhausted'].includes(value.classification) &&
    typeof value.commit === 'string' && /^[0-9a-f]{40}$/i.test(value.commit) &&
    Array.isArray(introduced) && (introduced.length > 0 || value.classification === 'unmeasured') &&
    introduced.every((id) => typeof id === 'string' && id.trim().length > 0);
}

/** Reconstruct the run-local edges from the ledger without rewriting the YAML snapshot. */
/** Apply validated, run-local edge growth to a graph snapshot. Exported for the graph simulator device. */
export function withGrowth(graph: GraphTemplateSpec, growth: readonly GraphGrowth[]): GraphTemplateSpec {
  return growth.reduce<GraphTemplateSpec>((current, item) => {
    const edge = current.edges.find((candidate) => candidate.from === item.undo.removeOutcome.from);
    if (!edge || !edge.map || !item.node || item.undo.removeNode !== item.node.nodeId ||
        current.nodes.some((node) => node.nodeId === item.node.nodeId) ||
        Object.hasOwn(edge.map, item.undo.removeOutcome.outcome) ||
        !item.edges.some((added) => added.from === edge.from && added.map?.[item.undo.removeOutcome.outcome] === item.node.nodeId)) {
      throw new Error('invalid saved graph growth');
    }
    return { ...current, nodes: [...current.nodes, item.node], edges: current.edges.map((candidate) => candidate === edge
      ? { ...edge, map: { ...edge.map, [item.undo.removeOutcome.outcome]: item.node.nodeId } } : candidate)
      .concat(item.undo.removeEdge ? [item.undo.removeEdge] : []) };
  }, graph);
}

/** Return scheduler order for a bounded linear subgraph that ends at its declared resume node. */
export function subscriptionAppendNodeOrder(proposal: GraphSubgraphAppendProposal): string[] {
  const nodeIds = proposal.nodes.map((node) => node.nodeId);
  const added = new Set(nodeIds);
  const edges = proposal.edges;
  const outcomeEdges = edges.filter((edge) => edge.on !== undefined || edge.map !== undefined || edge.branches !== undefined);
  const linearEdges = edges.filter((edge) => edge.on === undefined && edge.map === undefined && edge.branches === undefined);
  if (!proposal.reason.trim() || nodeIds.length === 0 || added.size !== nodeIds.length ||
    !added.has(proposal.entryNodeId) ||
    proposal.nodes.some((node) => !Number.isSafeInteger(node.maxVisits) || node.maxVisits < 1 || !node.recipe || !node.kind) ||
    linearEdges.some((edge) => edge.to === undefined || !added.has(edge.from) ||
      (!added.has(edge.to) && edge.to !== proposal.returnTo)) ||
    outcomeEdges.length > 1 || (outcomeEdges.length === 0 && proposal.failureTo !== undefined) ||
    (outcomeEdges.length === 1 && (() => {
      const edge = outcomeEdges[0]!;
      if (!proposal.failureTo || edge.on !== 'outcome' || !edge.map || edge.branches !== undefined || edge.to !== undefined || !added.has(edge.from)) return true;
      const keys = Object.keys(edge.map).sort().join(',');
      if (keys === 'done,failed') return edge.map.done !== proposal.returnTo || edge.map.failed !== proposal.failureTo;
      if (keys === 'error,fail,ok' || keys === 'error,fail,ok,recovery-required') {
        return edge.map.ok !== proposal.returnTo || edge.map.fail !== proposal.failureTo || !edge.map.fail;
      }
      return true;
    })())) {
    throw new Error('invalid saved subscriber graph append');
  }
  const outgoing = new Map<string, string>();
  for (const edge of linearEdges) {
    if (outgoing.has(edge.from)) throw new Error('invalid saved subscriber graph append');
    outgoing.set(edge.from, edge.to!);
  }
  const path: string[] = [];
  let cursor = proposal.entryNodeId;
  while (cursor !== proposal.returnTo) {
    if (!added.has(cursor) || path.includes(cursor)) throw new Error('invalid saved subscriber graph append');
    path.push(cursor);
    const next = outgoing.get(cursor);
    if (!next) {
      if (outcomeEdges.length === 1 && outcomeEdges[0]!.from === cursor) break;
      throw new Error('invalid saved subscriber graph append');
    }
    cursor = next;
  }
  if (path.length !== nodeIds.length || outgoing.size !== nodeIds.length - outcomeEdges.length ||
    (outcomeEdges.length === 1 && path.at(-1) !== outcomeEdges[0]!.from))
    throw new Error('invalid saved subscriber graph append');
  return path;
}

/** Restore subscriber-owned run-local subgraphs; each append is a bounded linear path ending at returnTo. */
export function withSubscriptionGraphAppends(graph: GraphTemplateSpec,
  appends: NonNullable<GraphRunState['subscriptionGraphAppends']>): GraphTemplateSpec {
  return appends.reduce<GraphTemplateSpec>((current, append) => {
    const { proposal } = append;
    subscriptionAppendNodeOrder(proposal);
    const nodeIds = proposal.nodes.map((node) => node.nodeId);
    const outcomeEdge = proposal.edges.find((edge) => edge.on === 'outcome');
    const recoveryTarget = outcomeEdge?.map?.['recovery-required'] ?? outcomeEdge?.map?.error;
    const recoveryHitl = recoveryTarget && recoveryTarget !== proposal.failureTo
      ? current.nodes.find((node) => node.nodeId === recoveryTarget && node.kind === 'hitl' && node.recipe === 'approval:repair-recovery')
      : undefined;
    const failureHitl = proposal.failureTo ? current.nodes.find((node) => node.nodeId === proposal.failureTo && node.kind === 'hitl'
      && (node.recipe === 'approval:repair-recovery' || node.recipe === 'approval:gate-heal-decision')) : undefined;
    if (!current.nodes.some((node) => node.nodeId === proposal.returnTo) ||
      (proposal.failureTo !== undefined && !current.terminalNodes.includes(proposal.failureTo)
        && !failureHitl) ||
      (recoveryTarget !== undefined && recoveryTarget !== proposal.failureTo && !recoveryHitl) ||
      nodeIds.some((nodeId) => !nodeId || current.nodes.some((node) => node.nodeId === nodeId)))
      throw new Error('invalid saved subscriber graph append');
    return { ...current, nodes: [...current.nodes, ...proposal.nodes], edges: [...current.edges, ...proposal.edges] };
  }, graph);
}

export function withAdaptiveGraphEdges(graph: GraphTemplateSpec,
  edges: NonNullable<GraphRunState['adaptiveGraphEdges']>, vocabulary: readonly string[]): GraphTemplateSpec {
  let current = graph;
  for (const edge of edges) {
    if (!current.nodes.some((node) => node.nodeId === edge.from) || !current.nodes.some((node) => node.nodeId === edge.to) ||
      !edge.triggerEvent.trim() || !edge.rationale.trim() || !vocabulary.includes(edge.triggerEvent))
      throw new Error('invalid saved adaptive graph edge');
    if (edge.triggerEvent === 'release.gate.waiver') {
      if (current.graphId !== KNOWN_ISSUE_ROUTE.graph || edge.from !== KNOWN_ISSUE_ROUTE.approval ||
          edge.to !== KNOWN_ISSUE_ROUTE.passed || edge.subscriberId !== 'arg-gate-waiver' ||
          edge.eventId !== T6_WAIVER_DOCUMENT_SHA || edge.rationale !== `JUD:${T6_WAIVER_TABLE_SHA}`)
        throw new Error('invalid saved release gate waiver edge');
      const source = current.edges.find((candidate) => candidate.from === edge.from);
      if (source?.map?.ok !== 'gate-same-run-recheck' || source.map.fail !== 'traffic-failed-restore')
        throw new Error('saved release gate waiver source differs');
      current = { ...current, edges: current.edges.map((candidate) => candidate === source
        ? { ...candidate, map: { ...candidate.map, 'waived-known-issue': edge.to } } : candidate) };
    }
  }
  return current;
}
