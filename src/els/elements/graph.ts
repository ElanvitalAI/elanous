// DESKTOP-GRAPH-VIEW (slice 1) — the graph-loop view as a read-only els element (tile · popup · tab). Pure reuse: the server
// hydrates persisted graph runs through the existing graph-view adapters (no live stream), the client renders the selected
// loop with `renderGraphView`. Keys only move the cursor (`j`/`k`, arrows) and ask for a re-hydrate (`r`); no write path.
import { listGraphRunRows, readGraphRun } from '../../graph-runner/runner.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { isAppBuildGraphId, projectAppBuildGraphRun } from '../../graph-view/app-build-adapter.js';
import { projectGraphLoopViews, type GraphLoopView } from '../../graph-view/model.js';
import { renderGraphView } from '../../graph-view/render.js';
import { isReleaseRunGraphId, projectReleaseRunGraph } from '../../graph-view/release-run-adapter.js';
import type { ElementDef } from './element.js';

export interface GraphTemplateStart {
  readonly id: string;
  readonly title: string;
}

/** A node the desktop can mark blocked and open as that node's worker terminal. */
export interface GraphScreenNode {
  readonly id: 'implement' | 'review' | 'judgment' | 'landing';
  readonly label: string;
  readonly status: 'done' | 'running' | 'blocked' | 'queued';
  readonly workerTerminal?: string;
}

export interface GraphElementProps {
  readonly cursor: number;
  readonly nowMs?: number;
  readonly loops?: readonly GraphLoopView[];
  readonly nodes?: readonly GraphScreenNode[];
  readonly selectedNode?: number;
  readonly openTerminal?: boolean;
  readonly templates?: readonly GraphTemplateStart[];
  readonly startedTemplate?: GraphTemplateStart;
}

const MAX_LOOPS = 40; // not-policy: render-side row cap for one element box, not a tunable

export function graphProps(raw: unknown): GraphElementProps | undefined {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) return undefined;
  const r = (raw ?? {}) as Record<string, unknown>;
  const cursor = typeof r.cursor === 'number' && Number.isInteger(r.cursor) && r.cursor >= 0 ? r.cursor : 0;
  const selectedNode = typeof r.selectedNode === 'number' && Number.isInteger(r.selectedNode) && r.selectedNode >= 0 ? r.selectedNode : 0;
  return {
    cursor,
    selectedNode,
    nowMs: typeof r.nowMs === 'number' ? r.nowMs : undefined,
    loops: Array.isArray(r.loops) ? (r.loops as GraphLoopView[]) : undefined,
    nodes: Array.isArray(r.nodes) ? r.nodes.filter(isScreenNode) : undefined,
    openTerminal: r.openTerminal === true,
    templates: Array.isArray(r.templates) ? r.templates.filter(isTemplate) : undefined,
    startedTemplate: isTemplate(r.startedTemplate) ? r.startedTemplate : undefined,
  };
}

function isScreenNode(value: unknown): value is GraphScreenNode {
  if (!value || typeof value !== 'object') return false;
  const node = value as Record<string, unknown>;
  return (node.id === 'implement' || node.id === 'review' || node.id === 'judgment' || node.id === 'landing')
    && typeof node.label === 'string'
    && (node.status === 'done' || node.status === 'running' || node.status === 'blocked' || node.status === 'queued')
    && (node.workerTerminal === undefined || typeof node.workerTerminal === 'string');
}

function isTemplate(value: unknown): value is GraphTemplateStart {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string' && typeof (value as { title?: unknown }).title === 'string';
}

/** Persisted runs → loop views, running first then newest. Unknown graph kinds are skipped (no adapter = nothing to draw). */
export function hydrateGraph(props: GraphElementProps, root?: string, nowMs: number = Date.now()): GraphElementProps {
  const instance = root ?? effectiveInstanceRoot();
  const { runs } = listGraphRunRows(instance);
  const events = runs.flatMap((row) => {
    if (!isAppBuildGraphId(row.graphId) && !isReleaseRunGraphId(row.graphId)) return [];
    try {
      const state = readGraphRun(row.graphId, row.runId, instance);
      return isAppBuildGraphId(state.graphId) ? projectAppBuildGraphRun(state) : projectReleaseRunGraph(state);
    } catch { return []; }
  });
  const loops = [...projectGraphLoopViews(events).values()]
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || b.startedAt - a.startedAt)
    .slice(0, MAX_LOOPS);
  return { ...props, nowMs, loops, cursor: Math.min(props.cursor, Math.max(0, loops.length - 1)) };
}

const NODE_MARK: Record<GraphScreenNode['status'], string> = { done: '✓', running: '◐', blocked: '✗ BLOCKED', queued: '○' };

function renderDesktopFlow(props: GraphElementProps): readonly string[] {
  const nodes = props.nodes ?? [];
  if (nodes.length === 0) return [];
  const selected = Math.min(props.selectedNode ?? 0, nodes.length - 1);
  const flow = nodes.map((node, index) => `${index === selected ? '[' : ''}${NODE_MARK[node.status]} ${node.label}${index === selected ? ']' : ''}`).join(' → ');
  const node = nodes[selected]!;
  const rows = ['implement → review → judgment → landing', flow];
  if (node.status === 'blocked') rows.push(`blocked node: ${node.label}`);
  if (props.openTerminal) rows.push(`worker terminal: ${node.workerTerminal ?? `(no worker terminal for ${node.id})`}`);
  if (props.startedTemplate) rows.push(`template started: ${props.startedTemplate.title} (${props.startedTemplate.id})`);
  return rows;
}

export function renderGraph(props: GraphElementProps, size: { readonly w: number; readonly h: number }): readonly string[] {
  const desktop = renderDesktopFlow(props);
  const loops = props.loops ?? [];
  if (loops.length === 0) return desktop.length > 0 ? desktop : ['(no graph runs yet)'];
  const cursor = Math.min(props.cursor, loops.length - 1);
  const list = loops.slice(0, Math.max(1, Math.min(loops.length, 6))).map((v, i) =>
    `${i === cursor ? '▸' : ' '} ${v.status.padEnd(9)} ${v.kind} ${v.title ?? v.loopId}`);
  const body = renderGraphView(loops[cursor]!, size.w, Math.max(1, size.h - list.length - desktop.length - 1), { nowMs: props.nowMs ?? 0, views: loops, color: false });
  return [...desktop, ...list, '', ...body];
}

export function graphKey(props: GraphElementProps, bytes: string): GraphElementProps | 'pass' {
  const last = Math.max(0, (props.loops?.length ?? 1) - 1);
  const nodeLast = Math.max(0, (props.nodes?.length ?? 1) - 1);
  if (bytes === 'j' || bytes === '\u001b[B') return { ...props, cursor: Math.min(last, props.cursor + 1) };
  if (bytes === 'k' || bytes === '\u001b[A') return { ...props, cursor: Math.max(0, props.cursor - 1) };
  if (bytes === 'l' || bytes === '\u001b[C') return { ...props, selectedNode: Math.min(nodeLast, (props.selectedNode ?? 0) + 1), openTerminal: false };
  if (bytes === 'h' || bytes === '\u001b[D') return { ...props, selectedNode: Math.max(0, (props.selectedNode ?? 0) - 1), openTerminal: false };
  if (bytes === '\r' || bytes === 'enter') return { ...props, openTerminal: true };
  if (bytes === 't') {
    const template = props.templates?.[0];
    return template ? { ...props, startedTemplate: template } : props;
  }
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
