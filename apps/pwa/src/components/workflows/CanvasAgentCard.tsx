'use client';

import { useMemo, useState } from 'react';
import { canvasUnitKey, canvasViewAdapter, type CanvasAgentInput, type CanvasAgentView } from './canvas-view-adapter';

type CanvasGraph = CanvasAgentView['graphs'][number];

function Graph({ graph, agentId, graphId, expanded, toggle }: { graph: CanvasGraph; agentId: string; graphId: string; expanded: readonly string[]; toggle: (id: string) => void }) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const width = Math.max(...graph.nodes.map(node => node.position.x + node.width), 1);
  const height = Math.max(...graph.nodes.map(node => node.position.y + node.height), 1);
  return <section aria-label={graph.id} className="overflow-auto">
    <h4>{graph.id}</h4>
    <div style={{ position: 'relative', width, height }}>
      <svg aria-hidden="true" width={width} height={height} style={{ position: 'absolute', inset: 0 }}>
        {graph.edges.map(edge => {
          const from = byId.get(edge.source); const to = byId.get(edge.target);
          if (!from || !to) return null;
          return <line key={edge.id} data-canvas-edge={edge.id} x1={from.position.x + from.width} y1={from.position.y + from.height / 2} x2={to.position.x} y2={to.position.y + to.height / 2} stroke="currentColor" />;
        })}
      </svg>
      {graph.nodes.map(node => <button type="button" key={node.id} data-canvas-node={node.id}
        aria-expanded={expanded.includes(canvasUnitKey(agentId, graphId, node.id))} onClick={() => toggle(canvasUnitKey(agentId, graphId, node.id))}
        className="rounded border border-border bg-card px-2 text-left"
        style={{ position: 'absolute', left: node.position.x, top: node.position.y, width: node.width, height: node.height }}>
        <strong>{node.label}</strong><span> · {node.badge}</span>
      </button>)}
    </div>
    {graph.units.map(unit => <Graph key={unit.id} graph={{ ...unit, units: [] }} agentId={agentId} graphId={JSON.stringify([graphId, unit.id])} expanded={expanded} toggle={toggle} />)}
  </section>;
}

/** Shared read-only rendering for the workbench and chat card. */
export function CanvasAgentCard({ input }: { input: Omit<CanvasAgentInput, 'expanded'> }) {
  const [agentExpanded, setAgentExpanded] = useState(false);
  const [expanded, setExpanded] = useState<readonly string[]>([]);
  const view = useMemo(() => canvasViewAdapter({ ...input, scopedExpansion: { agent: agentExpanded, units: expanded } }), [input, agentExpanded, expanded]);
  const toggle = (id: string) => setExpanded(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  if (!view) return null;
  return <section data-canvas-agent={view.id} className="rounded border border-border bg-card p-3">
    {view.expandable
      ? <button type="button" aria-expanded={agentExpanded} onClick={() => setAgentExpanded(current => !current)}>{view.name}</button>
      : <h3>{view.name}</h3>}
    <ul aria-label="Resources" className="flex flex-wrap gap-2">{view.ports.map(port => <li key={port}>{port}</li>)}</ul>
    {view.graphs.map(graph => <Graph key={graph.id} graph={graph} agentId={view.id} graphId={graph.id} expanded={expanded} toggle={toggle} />)}
    {view.missing.length > 0 && <p role="status">Unavailable: {view.missing.join(', ')}</p>}
  </section>;
}
