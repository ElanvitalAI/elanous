import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { elementOf, elementRenderers } from './index.js';
import {
  DEFAULT_SCENARIOS_DIR,
  loadUiScreenCatalog,
  loadUiScreenSync,
  lowerWidgetSpecsToElement,
  ui,
  type UiElementProps,
} from './ui.js';
import type { OverlayLayer } from '../overlay-stack.js';

const ANSI_RE = /\u001b\[[0-9;:?<=> ]*[@-~]/g;
const stripAnsi = (s: string): string => s.replace(ANSI_RE, '');

describe('ELS-UI-YAML-LOADER generic ui element', () => {
  test('registers generic ui element in ELEMENTS registry with zero src/dashboard imports', () => {
    expect(elementOf('ui')?.kind).toBe('ui');
    const src = readFileSync(resolve(import.meta.dir, 'ui.ts'), 'utf8');
    expect(/from\s+['"][^'"]*dashboard/.test(src)).toBe(false);
    expect(/require\(\s*['"][^'"]*dashboard/.test(src)).toBe(false);
  });

  test('loads and lowers all 3 seed scenarios (dashboard-default, heap-graph, iul-timeline-viewer) through catalog -> shorthand -> decode -> ElementDef', async () => {
    const { screens, errors } = await loadUiScreenCatalog(DEFAULT_SCENARIOS_DIR);
    expect(errors).toEqual([]);

    for (const id of ['dashboard-default', 'heap-graph', 'iul-timeline-viewer'] as const) {
      const fromCatalog = screens.get(id);
      expect(fromCatalog).toBeDefined();
      expect(fromCatalog!.specs.length).toBe(2);
      expect(fromCatalog!.errors).toEqual([]);
      expect(fromCatalog!.frames).toEqual(['tile', 'popup', 'tab']);
      expect(fromCatalog!.band).toBe('popup');

      const fromSync = loadUiScreenSync(id, DEFAULT_SCENARIOS_DIR);
      expect(fromSync.id).toBe(id);
      expect(fromSync.specs.length).toBe(fromCatalog!.specs.length);
    }
  });

  test('hydrates and renders all 3 seed screens via elementRenderers in tile and popup frames', () => {
    const renderers = elementRenderers(() => 'simple');
    const uiRender = renderers.ui!;
    expect(typeof uiRender).toBe('function');

    const seeds = [
      { screen: 'dashboard-default', expectText: ['Dashboard Default', '> ready', 'Overview'] },
      { screen: 'heap-graph', expectText: ['Heap Graph', 'Heap trend', 'heap: 42 MB'] },
      { screen: 'iul-timeline-viewer', expectText: ['IUL Timeline Viewer', 'timeline viewer', 'viewer ready'] },
    ] as const;

    for (const seed of seeds) {
      for (const frame of ['tile', 'popup'] as const) {
        const validated = ui.props({ screen: seed.screen, frame });
        expect(validated).toBeDefined();
        const hydrated = ui.hydrate!(validated!, {});
        expect(hydrated.errors).toEqual([]);
        expect(hydrated.lowered?.id).toBe(seed.screen);

        const layer: OverlayLayer = {
          id: `ui:${seed.screen}:${frame}`,
          kind: 'ui',
          key: seed.screen,
          band: hydrated.lowered!.band,
          seq: 1,
          rect: ui.rect(hydrated, 0),
          focus: ui.defaults.focus,
          props: hydrated,
        };
        const rows = uiRender(layer, { w: 72, h: 14 }, true).map(stripAnsi);
        expect(rows.length).toBe(14);
        const text = rows.join('\n');
        for (const snippet of seed.expectText) {
          expect(text).toContain(snippet);
        }
      }
    }
  });

  test('lowers dialog chrome to modal band & popup-only frame and rejects malformed props', () => {
    const lowered = lowerWidgetSpecsToElement(
      { id: 'confirm-dialog', title: 'Confirm Action' },
      [{ type: 'hello-text', id: 'confirm', config: { message: 'Approve?' }, chrome: { variant: 'dialog', title: 'Confirm' } }],
    );
    expect(lowered.band).toBe('modal');
    expect(lowered.frames).toEqual(['popup']);

    expect(ui.props(null)).toBeUndefined();
    expect(ui.props({})).toBeUndefined();
    expect(ui.props({ screen: '../escape' })).toBeUndefined();

    const inlineProps = ui.props({
      yaml: 'id: inline-demo\ntitle: Inline Demo\nlayout:\n  - widget: hello-text\n    id: hi\n    config:\n      message: "Hello YAML"\n',
    }) as UiElementProps;
    const hydrated = ui.hydrate!(inlineProps, {});
    expect(hydrated.title).toBe('Inline Demo');
    expect(hydrated.specs?.length).toBe(1);
    const rendered = ui.render(hydrated, { w: 60, h: 8 }, true).map(stripAnsi).join('\n');
    expect(rendered).toContain('Inline Demo');
    expect(rendered).toContain('Hello YAML');
  });
});
