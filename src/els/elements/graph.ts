// DESKTOP-GRAPH-VIEW (slice 1) — the graph-loop view as a read-only els element (tile · popup · tab). Pure reuse: the server
// hydrates persisted graph runs through the existing graph-view adapters (no live stream), the client renders the selected
// loop with `renderGraphView`. Keys only move the cursor (`j`/`k`, arrows) and ask for a re-hydrate (`r`); no write path.
import { listGraphRuns } from '../../graph-runner/runner.js';
import { isAppBuildGraphId, projectAppBuildGraphRun } from '../../graph-view/app-build-adapter.js';
import { projectGraphLoopViews, type GraphLoopView } from '../../graph-view/model.js';
import { renderGraphView } from '../../graph-view/render.js';
import { isReleaseRunGraphId, projectReleaseRunGraph } from '../../graph-view/release-run-adapter.js';
import type { ElementDef } from './element.js';

export interface GraphElementProps {
  readonly cursor: number;
  readonly nowMs?: number;
  readonly loops?: readonly GraphLoopView[];
}

const MAX_LOOPS = 40; // not-policy: render-side row cap for one element box, not a tunable

export function graphProps(raw: unknown): GraphElementProps | undefined {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) return undefined;
  const r = (raw ?? {}) as Record<string, unknown>;
  const cursor = typeof r.cursor === 'number' && Number.isInteger(r.cursor) && r.cursor >= 0 ? r.cursor : 0;
  return { cursor, nowMs: typeof r.nowMs === 'number' ? r.nowMs : undefined, loops: Array.isArray(r.loops) ? (r.loops as GraphLoopView[]) : undefined };
}

/** Persisted runs → loop views, running first then newest. Unknown graph kinds are skipped (no adapter = nothing to draw). */
export function hydrateGraph(props: GraphElementProps, root?: string, nowMs: number = Date.now()): GraphElementProps {
  const { runs } = listGraphRuns(root);
  const events = runs.flatMap((state) =>
    isAppBuildGraphId(state.graphId) ? projectAppBuildGraphRun(state)
      : isReleaseRunGraphId(state.graphId) ? projectReleaseRunGraph(state) : []);
  const loops = [...projectGraphLoopViews(events).values()]
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt)
    .slice(0, MAX_LOOPS);
  return { ...props, nowMs, loops, cursor: Math.min(props.cursor, Math.max(0, loops.length - 1)) };
}

export function renderGraph(props: GraphElementProps, size: { readonly w: number; readonly h: number }): readonly string[] {
  const loops = props.loops ?? [];
  if (loops.length === 0) return ['(no graph runs yet)'];
  const cursor = Math.min(props.cursor, loops.length - 1);
  const list = loops.slice(0, Math.max(1, Math.min(loops.length, 6))).map((v, i) =>
    `${i === cursor ? '▸' : ' '} ${v.status.padEnd(9)} ${v.kind} ${v.title ?? v.loopId}`);
  const body = renderGraphView(loops[cursor]!, size.w, Math.max(1, size.h - list.length - 1), { nowMs: props.nowMs ?? 0, views: loops, color: false });
  return [...list, '', ...body];
}

export function graphKey(props: GraphElementProps, bytes: string): GraphElementProps | 'pass' {
  const last = Math.max(0, (props.loops?.length ?? 1) - 1);
  if (bytes === 'j' || bytes === '\u001b[B') return { ...props, cursor: Math.min(last, props.cursor + 1) };
  if (bytes === 'k' || bytes === '\u001b[A') return { ...props, cursor: Math.max(0, props.cursor - 1) };
  if (bytes === 'r') return { ...props };
  return 'pass';
}

export const graph: ElementDef<GraphElementProps> = {
  kind: 'graph',
  defaults: { band: 'float', focus: 'owns' },
  frames: ['tile', 'popup', 'tab'],
  dress: {},
  props: graphProps,
  hydrate: (props) => hydrateGraph(props),
  rect: () => ({ anchor: 'center', w: '86%', h: '82%' }),
  render: (props, size) => renderGraph(props, size),
  key: (layer, bytes) => {
    const props = graphProps(layer.props);
    if (!props) return 'pass';
    const next = graphKey(props, bytes);
    return next === 'pass' ? 'pass' : { update: next };
  },
};
