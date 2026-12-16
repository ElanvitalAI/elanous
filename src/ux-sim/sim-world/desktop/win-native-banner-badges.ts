import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { parseHTML } from 'linkedom';
import { parse, stringify } from 'yaml';
import { APP_MENU_LAYOUT, buildAppMenuTemplate, installAppMenu } from '../../../../apps/desktop/src/shell/app-menu.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import { createAppWindow, installNavigationServices } from '../../../../apps/desktop/src/shell/app-window.js';
import { DESKTOP_FEATURES } from '../../../../apps/desktop/src/shell/feature-list.js';
import type { ElectronMainRuntime, ElectronMenuItemOption } from '../../../../apps/desktop/src/shell/shell.contract.js';
import { LimitedModeBanner, LimitedModeBannerView, LimitedModeProvider, wslBadgeText } from '../../../../apps/pwa/src/components/shell/LimitedModeBanner.js';
import { DesktopRail } from '../../../../apps/pwa/src/components/shell/DesktopRail.js';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client.js';
import { NexusProvider } from '../../../../apps/pwa/src/nexus/hooks/use-nexus-context.js';
import { handleHealth, setHealthIdentityResolversForTesting } from '../../../nexus/api/health.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { detectWinNativeMode, winNativeCaps } from '../../../platform/win-native-caps.js';
import { LIMITED_MODE_ENV, limitedModeFromHealth } from '../../../ui/windows-limited-mode.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
// Use the PWA's React instance and Next context even when the scene is run by the root CLI.
type PwaElement = ReturnType<typeof DesktopRail>;
const { act, createElement } = requirePwa('react') as {
  act(callback: () => Promise<void>): PromiseLike<void>;
  createElement<Props>(component: (props: Props) => PwaElement | null, props: Props & { key?: string }): PwaElement;
};
const { createRoot } = requirePwa('react-dom/client') as {
  createRoot(host: HTMLElement): { render(element: PwaElement): void; unmount(): void };
};
const { PathnameContext } = requirePwa('next/dist/shared/lib/hooks-client-context.shared-runtime') as {
  PathnameContext: { Provider(props: { value: string; children: PwaElement }): PwaElement };
};
const { renderToStaticMarkup } = requirePwa('react-dom/server') as {
  renderToStaticMarkup(element: ReturnType<typeof LimitedModeBannerView>): string;
};
const nativeEnv = { ...process.env, [LIMITED_MODE_ENV]: 'virtualization' };
const source = 'http://127.0.0.1/app/chat';
const native = () => detectWinNativeMode({ platform: 'win32', env: nativeEnv });

function shell(platform: 'win32' | 'darwin', electronOverrides: Partial<ElectronMainRuntime> = {}) {
  const electron = { app: { getPath: () => '', getVersion: () => '0.0.0', getLocale: () => 'en' }, ...electronOverrides } as ElectronMainRuntime;
  const runtime = createShellContext({ electron, platform, paths: { distDir: '', appIconPath: '' } });
  const { ctx } = runtime;
  const calls: string[] = [];
  installNavigationServices(ctx);
  ctx.state.activeBaseUrl = new URL(source).origin;
  ctx.state.showBeta = true;
  for (const feature of DESKTOP_FEATURES) feature.register(ctx);
  for (const id of ['booth-studio.open', 'credits.redeem', 'project.open-folder', 'first-run.connect-subscription', 'first-run.sign-in', 'first-run.wsl']) {
    ctx.hooks.menuAction(id, { click: () => { calls.push(id); } });
  }
  ctx.hooks.menuSlot('installed-apps', () => []);
  return { runtime, calls };
}

function build(platform: 'win32' | 'darwin', nativeMode: boolean, caps = winNativeCaps(), locale = 'en') {
  const { runtime, calls } = shell(platform);
  const { menuActions, menuSlots } = runtime.registry;
  const { template } = buildAppMenuTemplate(APP_MENU_LAYOUT, menuActions, menuSlots, platform, { native: nativeMode, caps, locale });
  return { runtime, calls, items: template.flatMap(({ submenu }) => submenu ?? []) };
}

function healthResponse(universeRoot: string, readCapsFile?: (path: string) => string) {
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  setHealthIdentityResolversForTesting({ limitedMode: native, readCapsFile, universeRoot: () => universeRoot, currentInstance: () => ({ kind: 'test' }) });
  try { return handleHealth(state, new TabRegistry(state)); }
  finally { setHealthIdentityResolversForTesting(undefined); }
}


function setCapabilityStatus(id: string, status: 'ok' | 'needs-wsl') {
  return (path: string) => {
    const ledger = parse(readFileSync(path, 'utf8')) as { capabilities: Array<{ id: string; status: string }> };
    const cap = ledger.capabilities.find((row) => row.id === id);
    assert.ok(cap);
    cap.status = status;
    return stringify(ledger);
  };
}

function installWithMissingLedger() {
  let template: ElectronMenuItemOption[] = [];
  let attempted = false;
  const { runtime, calls } = shell('win32', {
    Menu: {
      buildFromTemplate: (items) => items,
      setApplicationMenu: (menu) => { template = menu as ElectronMenuItemOption[]; },
    },
  });
  installAppMenu(runtime, {
    env: nativeEnv,
    readFile: () => { attempted = true; throw new Error('synthetic ledger read failure'); },
  });
  runtime.ctx.services.rebuildMenu();
  assert.ok(attempted);
  return { items: template.flatMap(({ submenu }) => submenu ?? []), calls };
}

async function clickPwaSetup(runtime: ReturnType<typeof shell>['runtime'], calls: string[], universeRoot: string) {
  let sourceUrl = source;
  let open: ((details: { url: string }) => { action: string }) | undefined;
  const webContents = Object.assign(new EventEmitter(), {
    getURL: () => sourceUrl,
    setWindowOpenHandler: (handler: typeof open) => { open = handler; },
  });
  class BrowserWindow extends EventEmitter {
    readonly contentView = { addChildView() {} };
    getContentSize() { return [1200, 850]; }
    isDestroyed() { return false; }
  }
  class WebContentsView {
    readonly webContents = webContents;
    setBounds() {}
  }
  Object.assign(runtime.ctx.electron, { BrowserWindow, WebContentsView });
  // Only navigation wiring is under test here. Do not start the daemon or activate the other features' windows.
  runtime.registry.windowCreated.length = 0;
  runtime.ctx.services.rebuildMenu = () => {};
  runtime.ctx.services.checkDaemon = async () => {};
  const previousMode = process.env[LIMITED_MODE_ENV];
  process.env[LIMITED_MODE_ENV] = nativeEnv[LIMITED_MODE_ENV];
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.assign(window, { location: new URL(source) });
  const globals = { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node,
    navigator: { userAgent: 'Electron/37.2.0', language: 'ko-KR' }, IS_REACT_ACT_ENVIRONMENT: true };
  const originals = Object.fromEntries(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const rootNode = window.document.getElementById('root')!;
  let root: ReturnType<typeof createRoot> | undefined;
  try {
    createAppWindow(runtime);
    assert.ok(open);
    const openWindow = open;
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    root = createRoot(rootNode);
    // Linkedom dispatches clicks without following anchors. Emulate only Electron's default new-window boundary.
    rootNode.addEventListener('click', (event) => {
      const link = (event.target as Element).closest('a[target="_blank"]');
      const url = link?.getAttribute('href');
      if (url && !event.defaultPrevented) assert.deepEqual(openWindow({ url }), { action: 'deny' });
    });
    let getHealth = () => healthResponse(universeRoot, setCapabilityStatus('browser', 'needs-wsl'));
    const client = createNexusClient({ baseUrl: new URL(source).origin, fetchImpl: Object.assign(
      async () => getHealth(), { preconnect: () => {} },
    ) });
    const app = createElement(PathnameContext.Provider, { value: '/chat',
      children: createElement(NexusProvider, { client, children: createElement(LimitedModeProvider, {
        children: [
          createElement(LimitedModeBanner, { key: 'banner' }),
          createElement(DesktopRail, { key: 'rail', current: '/chat', search: '', compact: false, advanced: false,
            enterprise: false, desktopMode: 'chat', needsYou: 0, onAction: (entry) => { calls.push(entry.id); } }),
        ],
      }) }),
    });
    await act(async () => root!.render(app));
    const banner = rootNode.querySelector('[data-limited-mode]');
    assert.match(banner?.textContent ?? '', /WSL 을 켜면 전체 기능/);
    const setup = banner?.querySelector<HTMLElement>('a');
    assert.ok(setup);
    assert.equal(setup.textContent, 'WSL 설정 열기');
    sourceUrl = 'http://127.0.0.1.evil.example/app/chat';
    await act(async () => setup.click());
    assert.deepEqual(calls, ['first-run.wsl']);
    sourceUrl = source;
    await act(async () => setup.click());
    assert.deepEqual(calls, ['first-run.wsl', 'first-run.wsl']);
    const browser = '[data-el="desktop.rail.browser"]';
    const browserBadge = rootNode.querySelector<HTMLElement>(`${browser} [data-needs-wsl-badge]`);
    assert.ok(browserBadge);
    assert.equal(browserBadge.textContent, 'WSL 필요');
    await act(async () => browserBadge.click());
    assert.deepEqual(calls, ['first-run.wsl', 'first-run.wsl', 'first-run.wsl']);
    assert.equal(rootNode.querySelector('[data-el="desktop.rail.chats"] [data-needs-wsl-badge]'), null);

    getHealth = () => healthResponse(universeRoot);
    await act(async () => { window.dispatchEvent(new window.Event('focus')); });
    assert.equal(rootNode.querySelector(`${browser} [data-needs-wsl-badge]`), null);
    assert.equal(rootNode.querySelector(browser)?.tagName, 'BUTTON');
    assert.equal(rootNode.querySelector('[data-el="desktop.rail.terminal"] [data-needs-wsl-badge]'), null);

    getHealth = () => Response.json({ ok: true });
    await act(async () => { window.dispatchEvent(new window.Event('focus')); });
    assert.equal(rootNode.querySelector('[data-limited-mode], [data-needs-wsl-badge]'), null);
  } finally {
    try { await act(async () => root?.unmount()); }
    finally {
      if (previousMode === undefined) delete process.env[LIMITED_MODE_ENV];
      else process.env[LIMITED_MODE_ENV] = previousMode;
      for (const [key, descriptor] of Object.entries(originals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
}

// 0.4.20 네이티브로 범위 안 needs-wsl 0건 — 새 needs-wsl 행은 이 단언을 깨뜨려야 한다.
const REMAINING_NEEDS_WSL = [] as const;

function unlockBrowserKeepLockedRoute() {
  return (path: string) => {
    const ledger = parse(readFileSync(path, 'utf8')) as { capabilities: Array<{ id: string; status: string; routes?: string[] }> };
    const browser = ledger.capabilities.find((row) => row.id === 'browser');
    const gated = ledger.capabilities.find((row) => row.id === 'dynamic-app-permissions');
    assert.ok(browser && gated);
    browser.status = 'ok';
    gated.status = 'needs-wsl';
    gated.routes = ['/federation'];
    return stringify(ledger);
  };
}

const english = [
  'Show or Hide Browser · WSL required', 'Open Location… · WSL required',
  'Pop Out or Dock Browser · WSL required', 'Keyboard Shortcuts · WSL required',
];

const missingLedgerEnglish = [
  'Terminal · WSL required', 'Agents · WSL required', 'Copilot · WSL required',
  'Open Folder as Project… · WSL required', 'Show or Hide Browser · WSL required',
  'Open Location… · WSL required', 'Pop Out or Dock Browser · WSL required',
  'Keyboard Shortcuts · WSL required', 'Switch Chat or Terminal mode · WSL required',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-BANNER-BADGES',
    title: 'Windows native menu and PWA hand off to the File menu WSL action',
    async run(ctx) {
      const lockedCaps = winNativeCaps({ readFile: setCapabilityStatus('browser', 'needs-wsl') });
      const { runtime, items, calls } = build('win32', Boolean(native()), lockedCaps);
      assert.deepEqual(items.flatMap(({ label }) => label?.endsWith('WSL required') ? [label] : []), english);
      assert.ok(items.find(item => item.label === 'Development environment')?.submenu?.some(item => item.label === 'Linux side (WSL)…'));
      assert.ok(items.some(({ label }) => label === 'Agents'));
      assert.ok(items.some(({ label }) => label === 'Copilot'));
      const browserToggle = items.find(({ label }) => label === 'Show or Hide Browser · WSL required');
      assert.ok(browserToggle?.click);
      browserToggle.click({ checked: false });
      assert.deepEqual(calls, ['first-run.wsl']);

      await clickPwaSetup(runtime, calls, ctx.universeRoot);

      assert.equal(build('win32', true).items.filter(({ label }) => label?.endsWith('WSL required')).length, 0);
      assert.equal(build('win32', false).items.filter(({ label }) => label?.endsWith('WSL required')).length, 0);
      assert.equal(build('darwin', true).items.filter(({ label }) => label?.endsWith('WSL required')).length, 0);
      const current = limitedModeFromHealth(await healthResponse(ctx.universeRoot).json());
      const currentCaps = winNativeCaps();
      assert.deepEqual(currentCaps.filter((cap) => cap.status === 'needs-wsl').map((cap) => cap.id), [...REMAINING_NEEDS_WSL]);
      assert.deepEqual(current?.needsWslCapabilities, [...REMAINING_NEEDS_WSL]);
      assert.equal(wslBadgeText(current, 'en', '/agents'), undefined);
      assert.equal(wslBadgeText(current, 'en', '/chat', 'browser'), undefined);
      assert.equal(wslBadgeText(current, 'en', '/chat', 'remote-federation'), undefined);
      assert.equal(wslBadgeText(current, 'en', '/chat', 'dynamic-app-permissions'), undefined);
      assert.equal(wslBadgeText(current, 'ko', '/chat', 'dynamic-app-permissions'), undefined);
      for (const row of currentCaps) {
        assert.equal(wslBadgeText(current, 'en', '/chat', row.id), undefined, row.id);
        assert.equal(wslBadgeText(current, 'ko', '/chat', row.id), undefined, row.id);
      }
      assert.match(renderToStaticMarkup(LimitedModeBannerView({ mode: current, locale: 'en' })), /Limited mode — WSL required for full functionality/);
      assert.match(renderToStaticMarkup(LimitedModeBannerView({ mode: current, locale: 'ko' })), /제한 모드 — WSL 을 켜면 전체 기능/);
      assert.equal(wslBadgeText(limitedModeFromHealth({ ok: true }), 'en', '/term'), undefined);
      ctx.recorder.event('desktop.win-native.badges', { labels: english, setupCalls: calls.length });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-BANNER-BADGES-EDGES',
    title: 'One unlocked capability updates menu and PWA, locked routes keep their badge, and old health preserves the guide',
    async run(ctx) {
      const readUnlockedLedger = unlockBrowserKeepLockedRoute();
      const caps = winNativeCaps({ readFile: readUnlockedLedger });
      const { items } = build('win32', true, caps, 'ko-KR');
      assert.deepEqual(items.flatMap(({ label }) => label?.endsWith('WSL 필요') ? [label] : []), []);
      assert.ok(items.some(({ label }) => label === 'Show or Hide Browser'));
      assert.ok(items.some(({ label }) => label === 'Agents'));
      assert.ok(items.some(({ label }) => label === 'Terminal'));
      assert.ok(items.some(({ label }) => label === 'Switch Chat or Terminal mode'));

      const fallback = installWithMissingLedger();
      assert.deepEqual(fallback.items.flatMap(({ label }) => label?.endsWith('WSL required') ? [label] : []), missingLedgerEnglish);
      for (const label of ['Terminal · WSL required', 'Show or Hide Browser · WSL required']) {
        const item = fallback.items.find((item) => item.label === label);
        assert.ok(item?.click);
        item.click({ checked: false });
      }
      assert.deepEqual(fallback.calls, ['first-run.wsl', 'first-run.wsl']);

      const unlocked = limitedModeFromHealth(await healthResponse(ctx.universeRoot, readUnlockedLedger).json());
      assert.equal(wslBadgeText(unlocked, 'en', '/term'), undefined);
      assert.equal(wslBadgeText(unlocked, 'en', '/agents'), undefined);
      assert.equal(wslBadgeText(unlocked, 'en', '/chat', 'browser'), undefined);
      // Negative assertion: routes and capabilities that remain needs-wsl keep their badge.
      assert.equal(wslBadgeText(unlocked, 'en', '/federation'), 'WSL required');
      assert.equal(wslBadgeText(unlocked, 'ko', '/federation'), 'WSL 필요');
      assert.equal(wslBadgeText(unlocked, 'en', '/chat', 'dynamic-app-permissions'), 'WSL required');
      assert.equal(wslBadgeText(unlocked, 'ko', '/chat', 'dynamic-app-permissions'), 'WSL 필요');

      const legacy = limitedModeFromHealth({ limitedMode: { reasons: ['policy'] } });
      assert.equal(wslBadgeText(legacy, 'en', '/term'), 'WSL required');
      assert.equal(wslBadgeText(legacy, 'ko', '/term'), 'WSL 필요');
      assert.equal(wslBadgeText(legacy, 'ko', '/chat'), undefined);
      const en = renderToStaticMarkup(LimitedModeBannerView({ mode: legacy, locale: 'en' }));
      assert.match(en, /WSL required for full functionality/);
      assert.match(en, /File › Linux side \(WSL\)…/);
      assert.match(renderToStaticMarkup(LimitedModeBannerView({ mode: legacy, locale: 'ko' })), /WSL 을 켜면 전체 기능/);
      ctx.recorder.event('desktop.win-native.badges.edges', { browserUnlocked: true, lockedRouteKeptBadge: true, legacyBadge: 'WSL required' });
      return { ok: true };
    },
  },
];
