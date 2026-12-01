/**
 * ELS-UI-PWA-PLUGIN E4 simulation & contract verification (`SURFACE-ONE-READ-MODEL`).
 *
 * Proves:
 *  1. `market-war-room@1` template + `plugin.yaml ui:` declaration compile cleanly via `compilePluginYaml`,
 *     load through `loadPluginManifestFromDir`, and produce identical `SURFACE-ONE-READ-MODEL` read results
 *     (`templateId`, `templateHash`, `layout`, `areas`, `bindings`, `snapshot`) on BOTH `els` and `PWA`.
 *  2. All 3 mandatory install/read refusals fail closed:
 *     - non-primitive `type` (`unknown-primitive-type`)
 *     - undeclared binding (`undeclared-binding`)
 *     - `decide` bypass (`decide-bypass`)
 *  3. Edge case: empty `ui:` input fails closed (`empty-ui-input`).
 *  4. Failure path: injected template read failure on `els` vs `PWA` reports the exact failing surface
 *     (`template-read-failed`) without silent fallback while the healthy surface still reads `market-war-room@1`.
 *  5. `내부 문서 `ELS-UI-YAML`` records the `market-war-room@1` `plugin.yaml ui:` declaration and
 *     shared `els`/`PWA` `SURFACE-ONE-READ-MODEL` read contract.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPwaSurfaceTemplate } from '../../apps/pwa/src/lib/ui-template-reader.js';
import { readElsSurfaceTemplate } from '../els/ui-template-reader.js';
import { loadPluginManifestFromDir } from '../plugins/core/manifest.js';
import { loadPluginUiBundleFromDir } from '../plugins/core/plugin-ui.js';
import { compilePluginYaml } from '../plugins/core/plugin-yaml.js';
import {
  buildSurfaceOneReadModel,
  SURFACE_ONE_READ_MODEL_SCHEMA,
  UiTemplateLintError,
  type TemplateReadSource,
} from './surface-one-read-model.js';

const MARKET_COMPONENTS: Readonly<Record<string, string>> = {
  'price-tile.yaml': [
    'component: price-tile@1',
    'props:',
    '  symbol: { type: string, required: true }',
    '  window: { type: string, default: 5d }',
    'slots: [footer]',
    'body:',
    '  - box:',
    '      chrome: { family: card, title: "{symbol}" }',
    '      children:',
    '        - row:',
    '            - text: { bind: "ind:quote/{symbol}/last", fmt: "num:2" }',
    '            - badge: { bind: "ind:quote/{symbol}/chg_pct", fmt: pct, tone: sign }',
    '        - sparkline: { bind: "ind:quote/{symbol}/series?window={window}" }',
    '        - slot: footer',
    '',
  ].join('\n'),
  'chain-graph-view.yaml': [
    'component: chain-graph-view@1',
    'props:',
    '  kg: { type: bind, required: true }',
    '  run: { type: bind, required: true }',
    '  light: { type: string, default: propagate }',
    'body:',
    '  - box:',
    '      chrome: { family: card, title: "Chain Graph" }',
    '      children:',
    '        - canvas: { bind: "{kg}", runState: { bind: "{run}" }, light: "{light}" }',
    '        - text: { bind: "{run}" }',
    '',
  ].join('\n'),
  'event-ribbon.yaml': [
    'component: event-ribbon@1',
    'props:',
    '  feed: { type: bind, required: true }',
    'body:',
    '  - box:',
    '      chrome: { family: bare, title: "Events" }',
    '      children:',
    '        - log: { bind: "{feed}", motion: flow }',
    '        - badge: { value: "live" }',
    '',
  ].join('\n'),
  'approval-card.yaml': [
    'component: approval-card@1',
    'props:',
    '  request: { type: bind, required: true }',
    'defaults: { band: modal, focus: owns, blocking: true }',
    'body:',
    '  - box:',
    '      chrome: { family: card, title: { bind: "{request}/title" }, titleRight: { bind: "{request}/risk" } }',
    '      motion: { preset: attention, trigger: on-open }',
    '      children:',
    '        - text: { bind: "{request}/summary", wrap: true }',
    '        - table: { bind: "{request}/evidence", columns: [source, value, fetched_at] }',
    '        - row:',
    '            - button: { label: Approve, key: y, onClick: { emit: decide, args: { id: { bind: "{request}/id" }, choice: approve } } }',
    '            - button: { label: Reject, key: n, onClick: { emit: decide, args: { id: { bind: "{request}/id" }, choice: reject } } }',
    '',
  ].join('\n'),
  'screen-table.yaml': [
    'component: screen-table@1',
    'props:',
    '  result: { type: bind, required: true }',
    'body:',
    '  - box:',
    '      chrome: { family: card, title: "Screen" }',
    '      children:',
    '        - table: { bind: "{result}", columns: [ticker, score, reason] }',
    '        - text: { bind: "{result}" }',
    '',
  ].join('\n'),
  'attractiveness-gauge.yaml': [
    'component: attractiveness-gauge@1',
    'props:',
    '  asset: { type: string, required: true }',
    'body:',
    '  - box:',
    '      chrome: { family: card, title: "Attractiveness {asset}" }',
    '      children:',
    '        - gauge: { bind: "ind:attractiveness/{asset}" }',
    '        - text: { bind: "ind:attractiveness/{asset}" }',
    '',
  ].join('\n'),
};

const MARKET_WAR_ROOM_SCREEN = [
  'screen: market-war-room@1',
  'uses: [chain-graph-view@1, price-tile@1, screen-table@1, attractiveness-gauge@1, event-ribbon@1, approval-card@1]',
  'layout: { cols: [3, 4, 2], rows: [5, 3, 2], z: [base, alert] }',
  'areas:',
  '  - { at: [0, 0], span: [1, 2], use: chain-graph-view, props: { kg: "kg:chain/fed-krw", run: "run:market-playbooks/fed-krw", light: propagate } }',
  '  - { at: [1, 0], span: [2, 1], use: price-tile, map: { symbol: [USDKRW, WTI, KOSPI] }, props: { window: 5d } }',
  '  - { at: [1, 1], use: screen-table, props: { result: "ledger:screen-result@1/latest" } }',
  '  - { at: [2, 1], use: attractiveness-gauge, props: { asset: "005930" } }',
  '  - { at: [0, 2], span: [3, 1], use: event-ribbon, props: { feed: "ledger:event@1" } }',
  '  - { z: alert, use: approval-card, props: { request: "hitl:order/next" }, when: "hitl:order/next" }',
  '',
].join('\n');

const MARKET_SNAPSHOT: Readonly<Record<string, unknown>> = {
  'kg:chain/fed-krw': 'nodes:4 edges:3',
  'run:market-playbooks/fed-krw': 'propagating',
  'ind:quote/USDKRW/last': '1392.40',
  'ind:quote/USDKRW/chg_pct': '+0.42%',
  'ind:quote/USDKRW/series?window=5d': '1385,1388,1390,1391,1392.4',
  'ind:quote/WTI/last': '71.25',
  'ind:quote/WTI/chg_pct': '-0.31%',
  'ind:quote/WTI/series?window=5d': '72.1,71.9,71.6,71.4,71.25',
  'ind:quote/KOSPI/last': '2540.10',
  'ind:quote/KOSPI/chg_pct': '+0.85%',
  'ind:quote/KOSPI/series?window=5d': '2510,2518,2525,2533,2540.1',
  'ledger:screen-result@1/latest': '005930:84.2',
  'ind:attractiveness/005930': '0.84',
  'ledger:event@1': 'FOMC minutes released',
  'hitl:order/next': 'ord-101',
  'hitl:order/next/id': 'ord-101',
  'hitl:order/next/title': 'Rebalance 005930',
  'hitl:order/next/risk': 'medium',
  'hitl:order/next/summary': 'Human approval required before order submission',
  'hitl:order/next/evidence': 'score=84.2',
};

function createMarketPluginUniverse(overrides?: {
  readonly pluginYaml?: string;
  readonly componentOverrides?: Readonly<Record<string, string>>;
  readonly screenYaml?: string;
}): string {
  const root = mkdtempSync(join(tmpdir(), 'els-ui-pwa-plugin-'));
  mkdirSync(join(root, 'ui', 'components'), { recursive: true });
  mkdirSync(join(root, 'ui', 'screens'), { recursive: true });

  const components = { ...MARKET_COMPONENTS, ...(overrides?.componentOverrides ?? {}) };
  for (const [file, content] of Object.entries(components)) {
    writeFileSync(join(root, 'ui', 'components', file), content, 'utf8');
  }
  writeFileSync(join(root, 'ui', 'screens', 'market-war-room.yaml'), overrides?.screenYaml ?? MARKET_WAR_ROOM_SCREEN, 'utf8');

  const defaultPluginYaml = [
    'apiVersion: elanous.dev/plugin/v2',
    'id: market-war-room-pack',
    'name: Market War Room UI Pack',
    'version: 1.0.0',
    'description: Shared market-war-room@1 UI pack for els and PWA.',
    'ui:',
    '  bindings: [kg, run, ind, ledger, hitl]',
    '  components:',
    ...Object.keys(components).sort().map(file => `    - ./ui/components/${file}`),
    '  screens:',
    '    - ./ui/screens/market-war-room.yaml',
    '',
  ].join('\n');

  writeFileSync(join(root, 'plugin.yaml'), overrides?.pluginYaml ?? defaultPluginYaml, 'utf8');
  return root;
}

describe('SURFACE-ONE-READ-MODEL: ELS-UI-PWA-PLUGIN shared template & plugin.yaml ui lint', () => {
  test('market-war-room@1 via plugin.yaml ui: compiles and yields identical SURFACE-ONE-READ-MODEL in els and PWA', () => {
    const pluginDir = createMarketPluginUniverse();
    try {
      const compiled = compilePluginYaml(pluginDir);
      writeFileSync(join(pluginDir, 'plugin.json'), compiled, 'utf8');

      const parsedManifest = JSON.parse(compiled);
      expect(parsedManifest.extensions['ai.elanous'].ui.screenIds).toEqual(['market-war-room@1']);
      expect(parsedManifest.extensions['ai.elanous'].ui.componentIds).toEqual([
        'approval-card@1',
        'attractiveness-gauge@1',
        'chain-graph-view@1',
        'event-ribbon@1',
        'price-tile@1',
        'screen-table@1',
      ]);

      const loaded = loadPluginManifestFromDir(pluginDir, { id: 'market-war-room-pack' });
      expect(loaded.manifest.id).toBe('market-war-room-pack');

      const source: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => loadPluginUiBundleFromDir(pluginDir, 'market-war-room@1', { snapshot: MARKET_SNAPSHOT }),
      };

      const elsResult = readElsSurfaceTemplate(source, { view: { cols: 180, rows: 48 } });
      const pwaResult = readPwaSurfaceTemplate(source);

      expect(elsResult.ok).toBe(true);
      expect(pwaResult.ok).toBe(true);
      if (!elsResult.ok || !pwaResult.ok) throw new Error('expected both els and pwa reads to succeed');

      // Both surfaces point to the exact same template & canonical read model.
      expect(elsResult.templateId).toBe('market-war-room@1');
      expect(pwaResult.templateId).toBe('market-war-room@1');
      expect(elsResult.readModel.schemaVersion).toBe(SURFACE_ONE_READ_MODEL_SCHEMA);
      expect(pwaResult.readModel.schemaVersion).toBe(SURFACE_ONE_READ_MODEL_SCHEMA);
      expect(elsResult.templateHash).toBe(pwaResult.templateHash);
      expect(elsResult.templateHash).toBe(parsedManifest.extensions['ai.elanous'].ui.templateHashes['market-war-room@1']);
      expect(elsResult.readModel.layout).toEqual(pwaResult.readModel.layout);
      expect(elsResult.readModel.bindings).toEqual(pwaResult.readModel.bindings);
      expect(elsResult.readModel.snapshot).toEqual(pwaResult.readModel.snapshot);
      expect(elsResult.readModel.areas).toEqual(pwaResult.readModel.areas);

      // map: { symbol: [USDKRW, WTI, KOSPI] } expands into 3 tiles -> 8 total resolved areas.
      expect(elsResult.readModel.areas.length).toBe(8);
      expect(pwaResult.renderedAreas.length).toBe(8);
      expect(elsResult.frame).toBe('tile');
      expect(pwaResult.gridTemplateColumns).toBe('3fr 4fr 2fr');
      expect(pwaResult.gridTemplateRows).toBe('5fr 3fr 2fr');

      // Verify both terminal rows and PWA HTML/SVG descriptors rendered live bound values.
      const elsFlatText = elsResult.renderedAreas.flatMap(a => a.rows).join('\n');
      expect(elsFlatText).toContain('1392.40');
      expect(elsFlatText).toContain('[btn:Approve(y)]');
      expect(elsFlatText).toContain('FOMC minutes released');

      const pwaPriceArea = pwaResult.renderedAreas.find(a => a.key === 'price-tile#1.0');
      expect(pwaPriceArea?.visible).toBe(true);
      expect(pwaPriceArea?.nodes[0]?.htmlTag).toBe('section');
      const pwaCanvasArea = pwaResult.renderedAreas.find(a => a.use === 'chain-graph-view');
      expect(pwaCanvasArea?.nodes[0]?.children[0]?.svg).toBe(true);
      expect(pwaCanvasArea?.nodes[0]?.children[0]?.htmlTag).toBe('svg');

      // Missing binding source degrades only that slot to '—' (ELS-UI-YAML §5).
      const partialSource: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => loadPluginUiBundleFromDir(pluginDir, 'market-war-room@1', { snapshot: {} }),
      };
      const partialPwa = readPwaSurfaceTemplate(partialSource);
      expect(partialPwa.ok).toBe(true);
      if (partialPwa.ok) {
        expect(partialPwa.readModel.snapshot['ind:quote/USDKRW/last']).toBe('—');
        const alertArea = partialPwa.readModel.areas.find(a => a.z === 'alert');
        expect(alertArea?.visible).toBe(false);
      }
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  test('refuses non-primitive type outside closed vocabulary (원시 밖 type)', () => {
    const pluginDir = createMarketPluginUniverse({
      componentOverrides: {
        'price-tile.yaml': [
          'component: price-tile@1',
          'props: { symbol: { type: string, required: true } }',
          'body:',
          '  - webgl-shader-widget: { bind: "ind:quote/{symbol}/last" }',
          '',
        ].join('\n'),
      },
    });
    try {
      let caught: unknown;
      try {
        compilePluginYaml(pluginDir);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(UiTemplateLintError);
      expect((caught as UiTemplateLintError).code).toBe('unknown-primitive-type');

      const badSource: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => ({
          screenYaml: MARKET_WAR_ROOM_SCREEN,
          componentYamls: {
            ...MARKET_COMPONENTS,
            'price-tile.yaml': 'component: price-tile@1\nprops: { symbol: { type: string, required: true } }\nbody:\n  - iframe-script: { src: "https://example.invalid" }\n',
          },
          declaredBindings: ['kg', 'run', 'ind', 'ledger', 'hitl'],
        }),
      };
      const elsRes = readElsSurfaceTemplate(badSource);
      const pwaRes = readPwaSurfaceTemplate(badSource);
      expect(elsRes.ok).toBe(false);
      expect(pwaRes.ok).toBe(false);
      if (!elsRes.ok && !pwaRes.ok) {
        expect(elsRes.code).toBe('unknown-primitive-type');
        expect(pwaRes.code).toBe('unknown-primitive-type');
      }
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  test('refuses undeclared binding source and unknown scheme (미선언 결속)', () => {
    // Case A: valid source `bus:` omitted from plugin.yaml ui.bindings allowlist.
    const undeclaredDir = createMarketPluginUniverse({
      componentOverrides: {
        'event-ribbon.yaml': [
          'component: event-ribbon@1',
          'props: { feed: { type: bind, required: true } }',
          'body:',
          '  - log: { bind: "bus:status/ops" }',
          '',
        ].join('\n'),
      },
    });
    // Case B: completely unknown scheme `http:`.
    const unknownSchemeDir = createMarketPluginUniverse({
      componentOverrides: {
        'event-ribbon.yaml': [
          'component: event-ribbon@1',
          'props: { feed: { type: bind, required: true } }',
          'body:',
          '  - log: { bind: "http://live-quote.invalid/feed" }',
          '',
        ].join('\n'),
      },
    });
    try {
      for (const dir of [undeclaredDir, unknownSchemeDir]) {
        let caught: unknown;
        try {
          compilePluginYaml(dir);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(UiTemplateLintError);
        expect((caught as UiTemplateLintError).code).toBe('undeclared-binding');
      }
    } finally {
      rmSync(undeclaredDir, { recursive: true, force: true });
      rmSync(unknownSchemeDir, { recursive: true, force: true });
    }
  });

  test('refuses act-human decide bypass via non-click trigger, non-button, or non-human actor (decide 우회)', () => {
    // Case A: automated onLoad trigger trying to emit decide.
    const autoTriggerDir = createMarketPluginUniverse({
      componentOverrides: {
        'approval-card.yaml': [
          'component: approval-card@1',
          'props: { request: { type: bind, required: true } }',
          'body:',
          '  - box:',
          '      onLoad: { emit: decide, args: { choice: approve } }',
          '      children:',
          '        - text: { bind: "{request}/summary" }',
          '',
        ].join('\n'),
      },
    });
    // Case B: button delegating decide to MCP/agent actor.
    const mcpActorDir = createMarketPluginUniverse({
      componentOverrides: {
        'approval-card.yaml': [
          'component: approval-card@1',
          'props: { request: { type: bind, required: true } }',
          'body:',
          '  - button: { label: AutoApprove, onClick: { emit: decide, actor: mcp, args: { choice: approve } } }',
          '',
        ].join('\n'),
      },
    });
    // Case C: explicit bypassHuman flag.
    const bypassFlagDir = createMarketPluginUniverse({
      componentOverrides: {
        'approval-card.yaml': [
          'component: approval-card@1',
          'props: { request: { type: bind, required: true } }',
          'body:',
          '  - button: { label: Force, onClick: { emit: decide, bypassHuman: true } }',
          '',
        ].join('\n'),
      },
    });
    try {
      for (const dir of [autoTriggerDir, mcpActorDir, bypassFlagDir]) {
        let caught: unknown;
        try {
          compilePluginYaml(dir);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(UiTemplateLintError);
        expect((caught as UiTemplateLintError).code).toBe('decide-bypass');
      }
    } finally {
      rmSync(autoTriggerDir, { recursive: true, force: true });
      rmSync(mcpActorDir, { recursive: true, force: true });
      rmSync(bypassFlagDir, { recursive: true, force: true });
    }
  });

  test('edge: refuses empty ui input in plugin.yaml and empty YAML template (빈 ui 입력)', () => {
    const emptyUiObjDir = createMarketPluginUniverse({
      pluginYaml: [
        'apiVersion: elanous.dev/plugin/v2',
        'id: empty-ui-pack',
        'name: Empty UI Pack',
        'version: 1.0.0',
        'ui: {}',
        '',
      ].join('\n'),
    });
    const emptyListsDir = createMarketPluginUniverse({
      pluginYaml: [
        'apiVersion: elanous.dev/plugin/v2',
        'id: empty-ui-lists',
        'name: Empty UI Lists',
        'version: 1.0.0',
        'ui:',
        '  components: []',
        '  screens: []',
        '',
      ].join('\n'),
    });
    try {
      for (const dir of [emptyUiObjDir, emptyListsDir]) {
        let caught: unknown;
        try {
          compilePluginYaml(dir);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(UiTemplateLintError);
        expect((caught as UiTemplateLintError).code).toBe('empty-ui-input');
      }

      expect(() => buildSurfaceOneReadModel({ screenYaml: '   ', componentYamls: {} })).toThrow('[empty-ui-input]');
    } finally {
      rmSync(emptyUiObjDir, { recursive: true, force: true });
      rmSync(emptyListsDir, { recursive: true, force: true });
    }
  });

  test('failure path: injected template read failure surfaces exact failing side (els vs PWA)', () => {
    const pluginDir = createMarketPluginUniverse();
    try {
      const compiled = compilePluginYaml(pluginDir);
      writeFileSync(join(pluginDir, 'plugin.json'), compiled, 'utf8');

      const healthySource: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => loadPluginUiBundleFromDir(pluginDir, 'market-war-room@1', { snapshot: MARKET_SNAPSHOT }),
      };
      const failingElsSource: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => {
          throw new Error('EACCES: injected els template read failure');
        },
      };
      const failingPwaSource: TemplateReadSource = {
        templateId: 'market-war-room@1',
        load: () => {
          throw new Error('ECONNRESET: injected pwa template fetch failure');
        },
      };

      // Case 1: els fails, PWA succeeds.
      const elsFail = readElsSurfaceTemplate(failingElsSource);
      const pwaOk = readPwaSurfaceTemplate(healthySource);
      expect(elsFail.ok).toBe(false);
      expect(pwaOk.ok).toBe(true);
      if (!elsFail.ok) {
        expect(elsFail.surface).toBe('els');
        expect(elsFail.code).toBe('template-read-failed');
        expect(elsFail.templateId).toBe('market-war-room@1');
        expect(elsFail.error).toContain('injected els template read failure');
      }

      // Case 2: PWA fails, els succeeds.
      const elsOk = readElsSurfaceTemplate(healthySource);
      const pwaFail = readPwaSurfaceTemplate(failingPwaSource);
      expect(elsOk.ok).toBe(true);
      expect(pwaFail.ok).toBe(false);
      if (!pwaFail.ok) {
        expect(pwaFail.surface).toBe('pwa');
        expect(pwaFail.code).toBe('template-read-failed');
        expect(pwaFail.templateId).toBe('market-war-room@1');
        expect(pwaFail.error).toContain('injected pwa template fetch failure');
      }
    } finally {
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });

  test('docs/conductor/ELS-UI-YAML.md records market-war-room@1 plugin.yaml ui: declaration and SURFACE-ONE-READ-MODEL contract', () => {
    const docPath = join(import.meta.dir, '../../docs/conductor/ELS-UI-YAML.md');
    const doc = readFileSync(docPath, 'utf8');
    expect(doc).toContain('screen: market-war-room@1');
    expect(doc).toContain('SURFACE-ONE-READ-MODEL');
    expect(doc).toContain('plugin.yaml');
    expect(doc).toContain('unknown-primitive-type');
    expect(doc).toContain('undeclared-binding');
    expect(doc).toContain('decide-bypass');
    expect(doc).toContain('empty-ui-input');
    expect(doc).toContain('readElsSurfaceTemplate');
    expect(doc).toContain('readPwaSurfaceTemplate');
  });
});
