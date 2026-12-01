// SIM-WORLD supervisors · ELS-LAYOUT-API (0.4.8 P1 · UX)
// Proves external MCP declarative layout control across 5 seeds:
// - Applies 3-region split + floating overlay layout via `els.layout.apply`
// - Resizes split ratios via `els.layout.resizeSplit` and overlay position/dimensions via `els.layout.moveResizeOverlay`
// - Captures synthetic PTY snapshot via `els.layout.snapshot` verifying exact frame dimensions, all 3 regions, and resized overlay.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  createElsLayoutMcpController,
  parseDeclarativeLayout,
  type ComputedLayoutGeometry,
} from '../../../els/layout-api.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneElsLayoutApi(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const cols = 120;
  const rows = 30;
  const initialYaml = `
version: 1
root:
  kind: split
  id: root-split
  direction: horizontal
  ratios: [30, 70]
  children:
    - { kind: pane, id: left-nav, paneId: nav-${seed}, title: "NAV-S${seed}" }
    - kind: split
      id: right-stack
      direction: vertical
      ratios: [65, 35]
      children:
        - { kind: pane, id: top-main, paneId: main-${seed}, title: "MAIN-S${seed}" }
        - { kind: pane, id: bottom-log, paneId: log-${seed}, title: "LOG-S${seed}" }
overlays:
  - { id: ov-cmd, title: "CMD-S${seed}", x: 40, y: 4, width: 30, height: 8, visible: true, zIndex: 5 }
`;

  const ctrl = createElsLayoutMcpController(parseDeclarativeLayout(initialYaml), { cols, rows });

  // External MCP call 1: resize horizontal split ratios based on seed
  const leftRatio = 25 + seed * 3;
  const rightRatio = 100 - leftRatio;
  const r1 = ctrl.callTool('els.layout.resizeSplit', {
    splitId: 'root-split',
    ratios: [leftRatio, rightRatio],
  }) as { ok: boolean; geometry: ComputedLayoutGeometry };
  if (!r1.ok || r1.geometry.panes.length !== 3) {
    return fail('resize-split-failed', JSON.stringify(r1));
  }

  // External MCP call 2: move & resize overlay
  const ovW = 34 + seed;
  const ovH = 9;
  const r2 = ctrl.callTool('els.layout.moveResizeOverlay', {
    overlayId: 'ov-cmd',
    x: 55 + seed,
    y: 5,
    width: ovW,
    height: ovH,
  }) as { ok: boolean; geometry: ComputedLayoutGeometry };
  if (!r2.ok || r2.geometry.overlays[0]?.width !== ovW || r2.geometry.overlays[0]?.height !== ovH) {
    return fail('move-resize-overlay-failed', JSON.stringify(r2));
  }

  // External MCP call 3: capture synthetic PTY snapshot inside isolated test universe
  const snap = ctrl.callTool('els.layout.snapshot', {
    paneBodyById: {
      [`nav-${seed}`]: [`seed=${seed} nav`],
      [`main-${seed}`]: [`seed=${seed} main`],
      [`log-${seed}`]: [`seed=${seed} log`],
    },
  }) as { ok: boolean; lines: readonly string[]; text: string; geometry: ComputedLayoutGeometry };
  if (
    !snap.ok
    || snap.lines.length !== rows
    || !snap.lines.every((l) => l.length === cols)
    || !snap.text.includes(`NAV-S${seed}`)
    || !snap.text.includes(`MAIN-S${seed}`)
    || !snap.text.includes(`LOG-S${seed}`)
    || !snap.text.includes(`OVERLAY:CMD-S${seed} (${ovW}x${ovH})`)
  ) {
    return fail('pty-snapshot-invalid', snap.text.slice(0, 400));
  }

  const outDir = join(ctx.universeRoot, `els-layout-s${seed}`);
  mkdirSync(outDir, { recursive: true });
  const snapFile = join(outDir, 'pty-snapshot.txt');
  writeFileSync(snapFile, snap.text + '\n', 'utf8');

  ctx.recorder.event('sup:els-layout-api', {
    seed,
    engine: ctx.engine,
    panes: snap.geometry.panes.length,
    overlaySize: `${ovW}x${ovH}`,
    snapFile,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-LAYOUT-API',
    title: 'ELS-LAYOUT-API: external MCP 3-region + overlay layout, resize, and PTY snapshot pass across 5 seeds',
    run: sceneElsLayoutApi,
  },
];
