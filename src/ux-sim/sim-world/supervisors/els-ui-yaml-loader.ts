// SIM-WORLD supervisors · ELS-UI-YAML-LOADER (0.4.8 P1 · OP)
// Proves the generic `ui` element lowers all 3 seed WidgetSpec v2 scenarios
// (`dashboard-default`, `heap-graph`, `iul-timeline-viewer`) via catalog -> shorthand -> decode -> ElementDef
// and renders cleanly in both `tile` and `popup` frames with zero `src/dashboard` imports across 5 seeds.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { elementOf, elementRenderers } from '../../../els/elements/index.js';
import {
  DEFAULT_SCENARIOS_DIR,
  loadUiScreenCatalog,
  ui,
} from '../../../els/elements/ui.js';
import type { OverlayLayer } from '../../../els/overlay-stack.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const ANSI_RE = /\u001b\[[0-9;:?<=> ]*[@-~]/g;
const stripAnsi = (s: string): string => s.replace(ANSI_RE, '');

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneElsUiYamlLoader(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;

  // 1. Generic `ui` element registered & zero src/dashboard imports
  if (elementOf('ui')?.kind !== 'ui') {
    return fail('ui-element-not-registered', { kind: elementOf('ui')?.kind });
  }
  const uiSrc = readFileSync(join(REPO, 'src', 'els', 'elements', 'ui.ts'), 'utf8');
  if (/from\s+['"][^'"]*dashboard/.test(uiSrc) || /require\(\s*['"][^'"]*dashboard/.test(uiSrc)) {
    return fail('dashboard-import-forbidden', { file: 'src/els/elements/ui.ts' });
  }

  // 2. Catalog + materialize across the 3 seed YAML scenarios
  const catalog = await loadUiScreenCatalog(DEFAULT_SCENARIOS_DIR);
  const seedSpecs = [
    { id: 'dashboard-default', markers: ['Dashboard Default', '> ready', 'Overview'] },
    { id: 'heap-graph', markers: ['Heap Graph', 'Heap trend', 'heap: 42 MB'] },
    { id: 'iul-timeline-viewer', markers: ['IUL Timeline Viewer', 'timeline viewer', 'viewer ready'] },
  ] as const;

  const renderers = elementRenderers(() => (seed % 2 === 0 ? 'fancy' : 'simple'));
  const uiRenderer = renderers.ui;
  if (!uiRenderer) return fail('ui-renderer-missing', {});

  const renderedScreens: Array<{ id: string; frame: string; rows: number; widgets: number }> = [];
  const boxW = 68 + (seed % 3) * 4;
  const boxH = 12 + (seed % 2) * 2;

  for (const s of seedSpecs) {
    const lowered = catalog.screens.get(s.id);
    if (!lowered || lowered.errors.length > 0 || lowered.specs.length === 0) {
      return fail('seed-scenario-lower-failed', { id: s.id, lowered });
    }
    for (const frame of ['tile', 'popup'] as const) {
      const valid = ui.props({ screen: s.id, frame });
      if (!valid) return fail('ui-props-rejected', { id: s.id, frame });
      const hydrated = ui.hydrate!(valid, {});
      if ((hydrated.errors?.length ?? 0) > 0 || !hydrated.lowered) {
        return fail('ui-hydrate-failed', { id: s.id, errors: hydrated.errors });
      }
      const layer: OverlayLayer = {
        id: `sim-ui-${s.id}-${frame}-s${seed}`,
        kind: 'ui',
        key: s.id,
        band: hydrated.lowered.band,
        seq: 1,
        rect: ui.rect(hydrated, 0),
        focus: ui.defaults.focus,
        props: hydrated,
      };
      const rows = uiRenderer(layer, { w: boxW, h: boxH }, true).map(stripAnsi);
      const joined = rows.join('\n');
      if (rows.length !== boxH) {
        return fail('ui-render-height-mismatch', { id: s.id, frame, got: rows.length, expected: boxH });
      }
      for (const m of s.markers) {
        if (!joined.includes(m)) {
          return fail('ui-render-missing-marker', { id: s.id, frame, marker: m, joined });
        }
      }
      renderedScreens.push({ id: s.id, frame, rows: rows.length, widgets: hydrated.lowered.specs.length });
    }
  }

  ctx.recorder.event('sup:els-ui-yaml-loader', {
    seed,
    engine: ctx.engine,
    seedCount: seedSpecs.length,
    renderedScreens,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'ELS-UI-YAML-LOADER',
    title: 'ELS-UI-YAML-LOADER: generic ui element lowers 3 WidgetSpec v2 seed scenarios into ElementDef and renders in tile/popup frames across 5 seeds',
    run: sceneElsUiYamlLoader,
  },
];
