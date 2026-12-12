'use client';

import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import { EDGE_FAMILY_COLOR, type RoutedEdge } from '@/lib/graph-edge-route';

/** GRAPH-EDGE-TIDY — draws a pre-routed edge (graph-edge-route.ts). React Flow's own source/target coordinates are
 *  ignored on purpose: the route was computed for all edges together (lanes, fanned ports, label collisions). */
export interface TidyEdgeData extends Record<string, unknown> {
  route: RoutedEdge;
  /** CANVAS-RUN-OVERLAY — the exit name the run last left through on this edge (run ledger projection). */
  runExit?: string;
}

export function TidyEdge({ id, data, selected, markerEnd, style, interactionWidth }: EdgeProps) {
  const route = (data as TidyEdgeData | undefined)?.route;
  const runExit = (data as TidyEdgeData | undefined)?.runExit;
  if (!route) return null;
  const color = EDGE_FAMILY_COLOR[route.family];
  const dashed = route.kind === 'back' || route.family === 'fallback';
  const dasharray = route.family === 'fallback' ? '8 4' : '6 4';
  return (
    <>
      <BaseEdge id={id} path={route.path} markerEnd={markerEnd} interactionWidth={interactionWidth ?? 16}
        style={{ stroke: color, strokeWidth: selected ? 3 : 2, ...(dashed ? { strokeDasharray: dasharray } : {}), ...style }} />
      {route.label && (
        <EdgeLabelRenderer>
          <div data-testid={`edge-label-${route.from}-${route.to}`} data-edge-family={route.family} data-edge-requires={(route.requires ?? []).join(',')}
            className="nodrag nopan pointer-events-none absolute whitespace-nowrap rounded-full border px-1.5 font-mono text-[12px] leading-[18px]"
            style={{
              transform: `translate(-50%, -50%) translate(${route.label.x}px, ${route.label.y}px)`,
              width: route.label.width,
              textAlign: 'center',
              borderColor: color,
              color,
              background: 'var(--background, #fff)',
              fontWeight: route.family === 'neutral' ? 500 : 600,
              ...(selected ? { boxShadow: `0 0 0 1px ${color}` } : {}),
            }}>
            {route.label.text}
          </div>
        </EdgeLabelRenderer>
      )}
      {runExit && (route.label || route.points.length > 0) && (
        <EdgeLabelRenderer>
          <RunExitPill route={route} runExit={runExit} />
        </EdgeLabelRenderer>
      )}
    </>
  );
}

/** CANVAS-RUN-OVERLAY — the exit the run last left through on this edge (labelled or not). */
export function RunExitPill({ route, runExit }: { route: Pick<RoutedEdge, 'label' | 'points' | 'from' | 'to'>; runExit: string }) {
  const at = runExitAnchor(route);
  return (
    <div data-testid={`edge-run-exit-${route.from}-${route.to}`}
      className="nodrag nopan pointer-events-none absolute whitespace-nowrap rounded bg-primary/15 px-1 font-mono text-[10px] text-primary"
      style={{ transform: `translate(-50%, 0) translate(${at.x}px, ${at.y}px)` }}>
      ⟶ {runExit}
    </div>
  );
}

/** CANVAS-RUN-OVERLAY — under the label when the edge has one, else at the middle point of its route. */
export function runExitAnchor(route: Pick<RoutedEdge, 'label' | 'points'>): { x: number; y: number } {
  if (route.label) return { x: route.label.x, y: route.label.y + 10 };
  const mid = route.points[Math.floor((route.points.length - 1) / 2)] ?? { x: 0, y: 0 };
  const next = route.points[Math.floor((route.points.length - 1) / 2) + 1] ?? mid;
  return { x: (mid.x + next.x) / 2, y: (mid.y + next.y) / 2 + 4 };
}

export const TIDY_EDGE_TYPES = { tidy: TidyEdge };
