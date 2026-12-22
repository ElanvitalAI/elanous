import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';

/** Reuse an authorized recipe; a supervisor cannot inject executable code. */
export interface ArgNodeAdjustment {
  kind: 'clone-node';
  nodeId: string;
  sourceNodeId: string;
  from: string;
  on: string;
  previousTo: string;
  rationale: string;
}
export interface ArgThroughput {
  before: number;
  after: number;
  windowMs: number;
}
export function argAdjustmentPolicy() {
  const policy = parse(readFileSync(new URL('../../graphs/policies/arg-node-adjustment.yaml', import.meta.url), 'utf8'));
  const positive = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error('Invalid ARG adjustment policy');
    return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(value)));
  };
  return { maxAddedNodes: positive(policy.max_added_nodes), verifyWindowMs: Math.min(2 ** 31 - 1, positive(policy.verify_window_ms)) };
}
export function withArgNodeAdjustments(graph: GraphTemplateSpec, edits: readonly ArgNodeAdjustment[] = []): GraphTemplateSpec {
  let current = graph;
  for (const edit of edits) {
    const source = current.nodes.find(node => node.nodeId === edit.sourceNodeId);
    if (!source || current.terminalNodes.includes(source.nodeId) || current.nodes.some(node => node.nodeId === edit.nodeId) ||
        !/^[a-z][a-z0-9-]*$/.test(edit.nodeId) || !edit.rationale.trim()) throw new Error('Invalid ARG clone node');
    let matched = false;
    const edges = current.edges.map(edge => {
      if (edge.from !== edit.from) return edge;
      if (edge.map?.[edit.on] === edit.previousTo) {
        matched = true;
        return { ...edge, map: { ...edge.map, [edit.on]: edit.nodeId } };
      }
      if (edge.on === edit.on && edge.to === edit.previousTo) {
        matched = true;
        return { ...edge, to: edit.nodeId };
      }
      return edge;
    });
    if (!matched) throw new Error('ARG adjustment source edge missing');
    edges.push(...current.edges.filter(edge => edge.from === source.nodeId).map(edge => ({ ...edge, from: edit.nodeId })));
    // Only reject cycles introduced by this edit; pre-existing bounded retry loops are valid.
    const pending = [edit.nodeId], visited = new Set<string>();
    while (pending.length) {
      const node = pending.pop()!;
      if (visited.has(node)) continue;
      visited.add(node);
      for (const edge of edges.filter(edge => edge.from === node)) {
        for (const to of [...(edge.to ? [edge.to] : []), ...Object.values(edge.map ?? {})]) {
          if (to === edit.from || to === edit.nodeId) throw new Error('ARG adjustment introduces a cycle');
          pending.push(to);
        }
      }
    }
    current = { ...current, nodes: [...current.nodes, { ...source, nodeId: edit.nodeId }], edges };
  }
  return current;
}
export async function verifyArgAdjustment<T extends { outcome: string; evidence: string; throughput?: ArgThroughput }>(
  verify: (signal: AbortSignal) => T | Promise<T>,
): Promise<T | { outcome: 'fail'; evidence: string }> {
  const { verifyWindowMs } = argAdjustmentPolicy();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([Promise.resolve().then(() => verify(controller.signal)), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('ARG throughput measurement deadline exceeded')); }, verifyWindowMs);
    })]);
    const m = result.throughput;
    if (result.outcome !== 'ok' || !m || ![m.before, m.after, m.windowMs].every(Number.isFinite) ||
        m.before < 0 || m.after <= m.before || m.windowMs !== verifyWindowMs)
      return { ...result, outcome: 'fail', evidence: 'ARG throughput gain not proven in the policy window' };
    return { ...result, evidence: `${result.evidence}; throughput ${m.before} -> ${m.after} / ${m.windowMs}ms` };
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
