// DESKTOP-WORK-CANVAS — a graph runner v2 run as organ-event@1 lines, so the same board shows a graph run (one card per
// node the run visited or is on) as it shows an organ. Pure: the run's view (graph-run-api graphRunView) in, lines out.
import type { GraphRunView } from '../graph-runner/graph-run-api.js';

export function graphRunEvents(view: GraphRunView): Record<string, unknown>[] {
  const organ = `graph-${view.graphId}`;
  const at0 = view.startedAt ?? view.nodes[0]?.startedAt ?? new Date(0).toISOString();
  const ids: string[] = [];
  for (const n of view.nodes) if (!ids.includes(n.nodeId)) ids.push(n.nodeId);
  if (view.currentNode && !ids.includes(view.currentNode.nodeId)) ids.push(view.currentNode.nodeId);
  const lines: Record<string, unknown>[] = [
    { type: 'goal.received', at: at0, organ, gen: 1, goal: `${view.graphId} · ${view.runId}`, project: null },
    { type: 'organ.formed', at: at0, organ, gen: 1, title: view.graphId, depts: { graph: { label: 'Graph runner' } }, nodes: ids.map((id) => ({ id, label: id, dept: 'graph', deps: [] })) },
  ];
  for (const n of view.nodes) {
    const started = n.startedAt ?? at0;
    lines.push({ type: 'node.started', at: started, organ, gen: 1, node: n.nodeId, dept: 'graph', note: n.reason ?? undefined });
    if (n.ok) lines.push({ type: 'node.done', at: n.endedAt ?? started, organ, gen: 1, node: n.nodeId, dept: 'graph', note: n.reason ?? (n.exit === null ? 'ok' : `exit ${n.exit}`) });
    else lines.push({ type: 'node.failed', at: n.endedAt ?? started, organ, gen: 1, node: n.nodeId, dept: 'graph', note: n.error ?? n.reason ?? (n.exit === null ? 'failed' : `exit ${n.exit}`) });
  }
  if (view.currentNode) {
    lines.push({ type: 'node.started', at: view.currentNode.startedAt, organ, gen: 1, node: view.currentNode.nodeId, dept: 'graph' });
    if (view.status === 'awaiting-approval') lines.push({ type: 'human.needed', at: view.currentNode.startedAt, organ, gen: 1, node: view.currentNode.nodeId, dept: 'graph', ask: 'Approval needed' });
  }
  if (view.status !== 'running' && view.status !== 'starting' && view.status !== 'paused' && view.status !== 'awaiting-approval') lines.push({ type: 'organ.dissolved', at: view.finishedAt ?? at0, organ, gen: 1, reason: view.status });
  return lines.map((l, i) => ({ v: 1, seq: i + 1, ...l }));
}
