import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse } from 'yaml';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { parseCellsLine } from '../../../../apps/desktop/src/cell-host.js';
import { DesignBrowserLink } from '../../../../apps/desktop/src/design/browser-link.js';
import { createDesktopBrowserBridge } from '../../../../apps/pwa/src/lib/design/desktop-browser-bridge.js';
import { DesignCanvasEditor } from '../../../../apps/pwa/src/components/design/DesignCanvasEditor.js';
import { createDesignBoard } from '../../../design/design-model.js';
import type { Cdp, PickedElement } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

const pack = parse(readFileSync(new URL('../../worlds/packs/desktop/DESIGN-BROWSER-SPLIT-TOGGLE.yaml', import.meta.url), 'utf8')) as {
  scenarios: [{ id: string; page: string; cell: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'> }];
};
const scene = pack.scenarios[0];
const pwaRequire = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwaRequire('react') as typeof import('../../../../apps/pwa/node_modules/@types/react');
const { createRoot } = pwaRequire('react-dom/client') as typeof import('../../../../apps/pwa/node_modules/@types/react-dom/client');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene.id,
  title: 'ED5 restores the Browser cell and highlights the corresponding selection in either direction',
  async run(ctx) {
    const app = new JSDOM('<main></main>', { url: scene.page, runScripts: 'outside-only' });
    const page = new JSDOM('<button id="pay" data-el="checkout.pay"></button><button id="back" class="back"></button>',
      { url: scene.page, runScripts: 'outside-only' });
    Object.defineProperty(app.window.navigator, 'userAgent', { value: 'Electron/' });
    app.window.HTMLElement.prototype.getBoundingClientRect = () => ({ ...scene.cell, left: scene.cell.x, top: scene.cell.y }) as DOMRect;
    const globals = { window: app.window, document: app.window.document, IS_REACT_ACT_ENVIRONMENT: true };
    const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true });
    const host = app.window.document.querySelector('main')!;
    let root = createRoot(host);
    let highlighted: Element | null = null;
    let resolved: Element | null = null;
    const picked = page.window.document.querySelector('#back')!;
    const cdp: Cdp = async (method, params) => {
      if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
      if (method === 'DOM.querySelectorAll') {
        const nodes = [...page.window.document.querySelectorAll(String(params?.selector))];
        resolved = nodes[0] ?? null;
        return { nodeIds: nodes.map((_, index) => index + 2) };
      }
      if (method === 'Overlay.highlightNode') highlighted = resolved;
      if (method === 'Overlay.hideHighlight') highlighted = null;
      if (method === 'Runtime.callFunctionOn') {
        const fn = page.window.eval(`(${String(params?.functionDeclaration)})`) as Function;
        const args = params?.arguments as { value: unknown }[];
        return { result: { value: fn.apply(picked, args.map(({ value }) => value)) } };
      }
      return {};
    };
    const tab = { view: { webContents: { isDestroyed: () => false, getURL: () => scene.page } } };
    const browser = Object.assign(Object.create(BrowserPane.prototype), {
      window: { webContents: { executeJavaScript: async (script: string) => app.window.eval(script) } },
      tab: () => tab,
      cdpFor: () => cdp,
      designHighlightWork: Promise.resolve(false),
      visible: true,
      isOpen: () => false,
      pushState: () => {},
      log: (message: string) => ctx.recorder.event('design-browser-log', { message }),
    }) as Pick<BrowserPane, 'highlightSelector' | 'setDesignSelectionSink' | 'isOpen'> & {
      selectDesignLayer(tab: unknown, pick: PickedElement, cdp: Cdp, objectId: string): Promise<boolean>;
      designHighlightWork: Promise<boolean>;
    };
    const link = new DesignBrowserLink({
      pane: () => browser,
      appPage: () => ({ executeJavaScript: async (script) => app.window.eval(script) }),
    });
    const bridge = createDesktopBrowserBridge();
    const cells: NonNullable<ReturnType<typeof parseCellsLine>>[] = [];
    const info = console.info;
    console.info = (line: string) => {
      const cell = parseCellsLine(line);
      if (cell) cells.push(cell);
      link.handleConsole(line);
    };
    const board = createDesignBoard({
      id: 'checkout', projectId: 'shop', title: 'Checkout', updatedAt: new Date(0).toISOString(),
      frames: [{
        id: 'checkout-frame', title: 'Checkout', stepId: null, device: 'web',
        width: scene.cell.width, height: scene.cell.height, layers: [
          { id: 'pay', name: 'Pay', kind: 'button', tokenRefs: {}, dataEl: 'checkout.pay' },
          { id: 'back', name: 'Back', kind: 'button', tokenRefs: {}, source: { file: 'checkout.css', selector: '.back' } },
          { id: 'note', name: 'Note', kind: 'text', tokenRefs: {} },
        ],
      }],
    });
    const render = () => act(async () => {
      root.render(createElement(DesignCanvasEditor, { board, frameId: board.frames[0]!.id, onSave: () => {}, browser: bridge }));
    });
    const press = (el: Element | undefined | null) => act(async () => {
      assert.ok(el, 'control exists');
      el.dispatchEvent(new app.window.MouseEvent('click', { bubbles: true }));
    });
    const modes = () => [...host.querySelectorAll('[data-el="design.canvas.view"] button')];
    const active = () => modes().find((el) => el.getAttribute('aria-pressed') === 'true')?.textContent;
    const layer = (id: string) => host.querySelector(`[data-el="design.canvas.layer"][data-layer-id="${id}"]`);
    const canvas = () => host.querySelector('[data-el="design.canvas.stage"]');
    try {
      await render();
      assert.deepEqual(modes().map((el) => el.textContent), ['캔버스만', '나란히', '브라우저만']);
      assert.equal(active(), '캔버스만');
      assert.ok(canvas() && !host.querySelector('[aria-label="브라우저"]'));

      await press(modes()[1]);
      assert.equal(active(), '나란히');
      assert.ok(canvas() && host.querySelector('[aria-label="브라우저"]'));
      assert.ok(cells.some((line) => line.kind === 'rects' && line.browser?.width === scene.cell.width));
      assert.ok(cells.some((line) => line.kind === 'open' && line.pane === 'browser'));

      await press(layer('pay'));
      await browser.designHighlightWork;
      assert.equal((highlighted as Element | null)?.id, 'pay');
      ctx.recorder.event('design-browser-selection', { direction: 'canvas-to-browser', element: 'pay' });

      await act(async () => {
        assert.equal(await browser.selectDesignLayer(tab, {
          url: scene.page, selector: '#back', text: '', outerHTML: picked.outerHTML, title: 'Checkout',
          rect: scene.cell,
        }, cdp, 'picked'), true);
      });
      assert.equal(layer('back')?.getAttribute('aria-pressed'), 'true');
      ctx.recorder.event('design-browser-selection', { direction: 'browser-to-canvas', layer: 'back' });

      await press(layer('note'));
      await browser.designHighlightWork;
      assert.equal(highlighted, null);
      const reason = host.querySelector('[data-el="design.canvas.link-note"]')?.textContent;
      assert.match(reason ?? '', /Note.*has no page element linked/u);
      ctx.recorder.event('design-browser-unmapped', { highlighted: false, reason });

      await press(modes()[2]);
      assert.equal(active(), '브라우저만');
      assert.ok(!canvas() && host.querySelector('[aria-label="브라우저"]'));
      await act(async () => root.unmount());
      root = createRoot(host);
      await render();
      assert.equal(active(), '브라우저만');
      assert.ok(!canvas());
      await press(modes()[0]);
      assert.equal(active(), '캔버스만');
      assert.ok(canvas() && !host.querySelector('[aria-label="브라우저"]'));
      assert.equal(cells.at(-1)?.kind, 'close');
      ctx.recorder.event('design-browser-layout', { layouts: ['canvas', 'split', 'browser'], reopened: 'browser' });
      return { ok: true };
    } finally {
      await act(async () => root.unmount());
      await browser.designHighlightWork;
      bridge.dispose();
      console.info = info;
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
      app.window.close();
      page.window.close();
    }
  },
}];
