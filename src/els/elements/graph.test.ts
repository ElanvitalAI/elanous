import { describe, expect, test } from 'bun:test';
import { projectGraphLoopViews } from '../../graph-view/model.js';
import { APP_BUILD_SIM_EVENTS, GRAPH_VIEW_SIM_NOW } from '../../graph-view/sim-scripts.js';
import { ELEMENTS } from './index.js';
import { graphKey, graphProps, hydrateGraph, renderGraph } from './graph.js';

const loops = [...projectGraphLoopViews(APP_BUILD_SIM_EVENTS).values()];

describe('graph element', () => {
  test('is registered and validates props', () => {
    expect(ELEMENTS.graph?.kind).toBe('graph');
    expect(graphProps(undefined)).toEqual({ cursor: 0, nowMs: undefined, loops: undefined });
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
});
