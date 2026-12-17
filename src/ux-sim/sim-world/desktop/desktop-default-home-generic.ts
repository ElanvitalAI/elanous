// A fresh desktop's real chat and utility screens, with a fake daemon and device storage.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { shownUtilities, utilityCommandItems, utilityMenuRoutes } from '../../../maturity/desktop-utilities.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DEFAULT-HOME-GENERIC',
  title: 'Generic chat home with opt-in stock utility',
  async run(ctx) {
    const registryPath = '../../../../apps/pwa/src/lib/desktop-utilities.ts';
    const { DESKTOP_UTILITIES: registry } = await import(registryPath);
    // React is resolved from the same installation as the PWA components.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const pagePath = '../../../../apps/pwa/src/app/chat/page.tsx';
    const utilityPath = '../../../../apps/pwa/src/components/utilities/UtilityScreen.tsx';
    const providerPath = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
    const sessionsPath = '../../../../apps/pwa/src/lib/sessions-service.ts';
    const { _resetSessionsServiceSingletonForTest } = await import(sessionsPath);
    const { default: ChatPage } = await import(pagePath);
    const { UtilityScreen } = await import(utilityPath);
    const { DaemonContext } = await import(providerPath);
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://device/app/chat/' });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    Object.defineProperty(dom.window.navigator, 'userAgent', { value: 'Mozilla/5.0 Electron/33.0.0' });
    const globals = {
      window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
      localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const paths: string[] = [];
    const client = { fetchJson: async (path: string) => {
      paths.push(path);
      if (path === '/v1/organs') return { organs: [], version: 0 };
      if (path.startsWith('/v1/organs?')) return new Promise(() => {}); // No new activity during the long poll.
      if (path === '/v1/health') return { ok: true };
      if (path === '/v1/projects') return { projects: [] };
      return { sessions: [], messages: [] };
    }, sessionStoreEventsUrl: () => '', voiceWsUrl: () => '', connectAcp: () => { throw Error('offline'); } };
    const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'one', setSessionId: () => {}, setConfig: () => {} };
    const host = dom.window.document.getElementById('root')!;
    let root: ReturnType<typeof createRoot>;
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const check = (name: string, ok: boolean, observed: unknown) => checks.push({ name, ok, observed });
    const render = async (component: unknown) => act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon }, component)); });
    try {
      Object.assign(globalThis, globals);
      root = createRoot(host);
      await render(createElement(ChatPage));
      const space = host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
      check('desktop starts in chat', space === 'chat', space);
      const chat = host.textContent ?? '';
      check('fresh chat has no stock launcher', !!host.querySelector('textarea') && !chat.includes('Stock indicators') && !host.querySelector('[aria-label="Stock indicators"]'), chat.slice(0, 300));
      const normal = shownUtilities(registry, { advanced: false }).map((u) => u.title);
      const palette = utilityCommandItems(registry, { advanced: false }).map((u) => u.label);
      const menu = utilityMenuRoutes(registry, { advanced: false }).map((u) => u.label);
      const expected = JSON.stringify(['Absorb', 'Notes']);
      check('normal rail, palette and menu are pinned', [normal, palette, menu].every((rows) => JSON.stringify(rows) === expected), { normal, palette, menu });
      const stock = shownUtilities(registry, { advanced: true }).find((u) => u.id === 'stock-indicators');
      check('advanced reveals stock view only', !!stock && stock.visible === false && JSON.stringify(stock.requires) === '["advanced"]' && JSON.stringify(stock.entry) === '{"view":"stock"}', stock);
      await render(createElement(UtilityScreen, { id: 'stock-indicators' }));
      check('direct selection without advanced is refused', !!host.querySelector('[data-elanous-utility-missing="stock-indicators"]'), host.textContent);
      dom.window.localStorage.setItem('elanous.desktop.advanced', '1');
      await render(createElement('div'));
      await render(createElement(UtilityScreen, { id: 'stock-indicators' }));
      const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Stock indicators');
      check('advanced selection shows closed launcher', !!button && button.getAttribute('aria-expanded') === 'false' && !host.querySelector('section[aria-label="Stock indicators"]'), host.textContent);
      if (button) await act(async () => button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
      check('explicit click opens stock view', !!host.querySelector('section[aria-label="Stock indicators"]') && button?.getAttribute('aria-expanded') === 'true', host.textContent);
      writeFileSync(join(ctx.universeRoot, 'fake-daemon-requests.json'), JSON.stringify(paths));
      for (const c of checks) ctx.recorder.event('check', c);
      const failed = checks.filter((c) => !c.ok).map((c) => c.name);
      return failed.length ? { ok: false, diff: failed.join('; '), reason: failed.join('; ') } : { ok: true };
    } finally {
      try {
        if (root) await act(async () => root.unmount());
        _resetSessionsServiceSingletonForTest();
      } finally {
        for (const [key, descriptor] of previous) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
        dom.window.close();
      }
    }
  },
}];
