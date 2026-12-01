import { describe, expect, test } from 'bun:test';
import {
  computeLayoutGeometry,
  createElsLayoutMcpController,
  parseDeclarativeLayout,
  type ComputedLayoutGeometry,
} from './layout-api.js';

const THREE_REGION_YAML = `
version: 1
root:
  kind: split
  id: root-h
  direction: horizontal
  ratios: [25, 75]
  children:
    - { kind: pane, id: region-nav, paneId: agents, title: "AGENTS" }
    - kind: split
      id: right-v
      direction: vertical
      ratios: [60, 40]
      children:
        - { kind: pane, id: region-main, paneId: op-main, title: "OP-MAIN" }
        - { kind: pane, id: region-logs, paneId: logs-tail, title: "LOGS" }
overlays:
  - { id: ov-status, title: "STATUS", x: 50, y: 4, width: 32, height: 8, visible: true, zIndex: 10 }
`;

describe('ELS-LAYOUT-API', () => {
  test('parses declarative YAML 3-region + overlay layout, resizes splits and overlay via MCP, and renders exact PTY snapshot', () => {
    const initial = parseDeclarativeLayout(THREE_REGION_YAML);
    const ctrl = createElsLayoutMcpController(initial, { cols: 120, rows: 30 });

    const before = ctrl.callTool('els.layout.get') as { ok: boolean; geometry: ComputedLayoutGeometry };
    expect(before.ok).toBe(true);
    expect(before.geometry.panes.length).toBe(3);
    expect(before.geometry.panes[0]).toMatchObject({ id: 'region-nav', x: 0, y: 0, width: 30, height: 30 });
    expect(before.geometry.panes[1]).toMatchObject({ id: 'region-main', x: 30, y: 0, width: 90, height: 18 });
    expect(before.geometry.panes[2]).toMatchObject({ id: 'region-logs', x: 30, y: 18, width: 90, height: 12 });
    expect(before.geometry.overlays[0]).toMatchObject({ id: 'ov-status', x: 50, y: 4, width: 32, height: 8 });

    // Resize root horizontal split from 25:75 -> 40:60 via external MCP tool
    const resized = ctrl.callTool('els.layout.resizeSplit', { splitId: 'root-h', ratios: [40, 60] }) as {
      ok: boolean;
      geometry: ComputedLayoutGeometry;
    };
    expect(resized.ok).toBe(true);
    expect(resized.geometry.panes[0]).toMatchObject({ id: 'region-nav', width: 48, height: 30 });
    expect(resized.geometry.panes[1]).toMatchObject({ id: 'region-main', x: 48, width: 72, height: 18 });

    // Move & resize floating overlay via external MCP tool
    const moved = ctrl.callTool('els.layout.moveResizeOverlay', {
      overlayId: 'ov-status',
      x: 64,
      y: 6,
      width: 40,
      height: 10,
    }) as { ok: boolean; geometry: ComputedLayoutGeometry };
    expect(moved.ok).toBe(true);
    expect(moved.geometry.overlays[0]).toMatchObject({ id: 'ov-status', x: 64, y: 6, width: 40, height: 10 });

    // Capture synthetic PTY snapshot verifying exact 30x120 frame with all 3 regions + resized overlay
    const snap = ctrl.callTool('els.layout.snapshot', {
      paneBodyById: {
        agents: ['HAND-AGY-1 working'],
        'op-main': ['release 0.4.8 active'],
        'logs-tail': ['pregate green'],
      },
    }) as { ok: boolean; lines: readonly string[]; text: string };
    expect(snap.ok).toBe(true);
    expect(snap.lines.length).toBe(30);
    expect(snap.lines.every((l) => l.length === 120)).toBe(true);
    expect(snap.text).toContain('AGENTS (48x30)');
    expect(snap.text).toContain('OP-MAIN (72x18)');
    expect(snap.text).toContain('LOGS (72x12)');
    expect(snap.text).toContain('OVERLAY:STATUS (40x10)');
  });

  test('validates malformed layout inputs and computes clamped overlays cleanly', () => {
    expect(() => parseDeclarativeLayout('version: 1\nroot: { kind: split, id: s1, direction: horizontal, ratios: [1], children: [] }')).toThrow();
    const layout = parseDeclarativeLayout(THREE_REGION_YAML);
    const smallViewport = { cols: 60, rows: 20 };
    const small = computeLayoutGeometry(layout, smallViewport);
    expect(small.overlays[0]!.x + small.overlays[0]!.width <= smallViewport.cols).toBe(true);
    expect(small.overlays[0]!.y + small.overlays[0]!.height <= smallViewport.rows).toBe(true);
  });
});
