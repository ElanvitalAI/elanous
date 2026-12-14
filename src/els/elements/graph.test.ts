import { describe, expect, test } from 'bun:test';
import { projectGraphLoopViews } from '../../graph-view/model.js';
import { APP_BUILD_SIM_EVENTS, GRAPH_VIEW_SIM_NOW } from '../../graph-view/sim-scripts.js';
import { ELEMENTS } from './index.js';
import { graphKey, graphProps, hydrateGraph, renderGraph } from './graph.js';

const loops = [...projectGraphLoopViews(APP_BUILD_SIM_EVENTS).values()];

describe('graph element', () => {
  test('is registered and validates props', () => {
    expect(ELEMENTS.graph?.kind).toBe('graph');
    expect(graphProps(undefined)).toEqual({ cursor: 0, selectedNode: 0, nowMs: undefined, loops: undefined, nodes: undefined, openTerminal: false, templates: undefined, startedTemplate: undefined });
    expect(graphProps('x')).toBeUndefined();
    expect(graphProps({ cursor: -1 })?.cursor).toBe(0);
  });
  test('renders the sim loop and an empty state', () => {
    expect(renderGraph({ cursor: 0 }, { w: 100, h: 20 })).toEqual(['(no graph runs yet)']);
    const rows = renderGraph({ cursor: 0, nowMs: GRAPH_VIEW_SIM_NOW, loops }, { w: 100, h: 20 });
    expect(rows.join('\n')).toContain('app_build');
    expect(rows[0]).toContain('app_build');
  });
  test('keys move the cursor and pass the rest', () => {
    const p = { cursor: 0, loops: [...loops, ...loops] };
    expect((graphKey(p, 'j') as { cursor: number }).cursor).toBe(1);
    expect((graphKey({ ...p, cursor: 1 }, 'k') as { cursor: number }).cursor).toBe(0);
    expect(graphKey(p, 'x')).toBe('pass');
  });
  test('hydrate on a missing root yields no loops', () => {
    expect(hydrateGraph({ cursor: 3 }, '/nonexistent-graph-root', 1).loops).toEqual([]);
  });

  test('shows the work flow, a blocked node, its worker terminal, and a started template', () => {
    const scene = {
      cursor: 0,
      selectedNode: 2,
      nodes: [
        { id: 'implement' as const, label: 'implementation', status: 'done' as const },
        { id: 'review' as const, label: 'review', status: 'done' as const },
        { id: 'judgment' as const, label: 'judgment', status: 'blocked' as const, workerTerminal: 'pty:judgment-worker' },
        { id: 'landing' as const, label: 'landing', status: 'queued' as const },
      ],
      templates: [{ id: 'implement-loop', title: 'Implement loop' }],
    };
    const selected = graphKey(scene, 'enter');
    expect(selected).not.toBe('pass');
    const started = graphKey(selected as typeof scene, 't');
    expect(started).not.toBe('pass');
    const screen = renderGraph(started as typeof scene, { w: 120, h: 16 }).join('\n');
    expect(screen).toContain('implement → review → judgment → landing');
    expect(screen).toContain('✗ BLOCKED judgment');
    expect(screen).toContain('blocked node: judgment');
    expect(screen).toContain('worker terminal: pty:judgment-worker');
    expect(screen).toContain('template started: Implement loop (implement-loop)');
  });
});

test('graph props reject malformed node and template entries from untrusted clients', () => {
  const props = graphProps({ nodes: [null, { id: 'implement', label: 'ok', status: 'running' }, { id: 'unknown', label: 'bad', status: 'running' }], templates: [null, { id: 3, title: 'bad' }, { id: 'safe', title: 'Safe' }] });
  expect(props?.nodes).toEqual([{ id: 'implement', label: 'ok', status: 'running' }]);
  expect(props?.templates).toEqual([{ id: 'safe', title: 'Safe' }]);
});
