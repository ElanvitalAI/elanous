// ENT-SPACE-HOME — /space enterprise space home renders on both desktop and PWA via the same route,
// and inside the desktop shell with a PNG screenshot capture of the rendered shell + /space home.
// The product change is already on main (feat(space,desktop): ENT-SPACE-HOME — /space home route across
// PWA and desktop shell); this scene is the cell's SimKit evidence. Shell pinning (isDesktopAppUrl) is the
// desktop app's own contract, covered by apps/desktop/src/menu-routes.test.ts — the scene stays on repo-public code.
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { parse as parseYaml } from 'yaml';
import { desktopEntryShown, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import { maturityOn } from '../../../maturity/feature-maturity.js';
import type { SpaceHomeSnapshot } from '../../../../apps/pwa/src/lib/space-home.js';
import { renderSvgToPngIsolated } from '../../../capture/svg-png-isolated.js';
import { handleStaticAppRequest, pathMatchesStaticPrefix } from '../../../nexus/api/static-app.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const DESKTOP_WIDTH = 1280; // Source: standard desktop shell capture viewport width (matches desktop-stage-capture)
const DESKTOP_HEIGHT = 800; // Source: standard desktop shell capture viewport height (matches desktop-stage-capture)
const PNG_MAGIC_HEX = '89504e470d0a1a0a'; // Source: ISO/IEC 15948 PNG 8-byte file signature

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildSpaceDesktopShellSvg(doc: Document, width = DESKTOP_WIDTH, height = DESKTOP_HEIGHT): string {
  const railLinks = [...doc.querySelectorAll('aside nav a')]
    .map((el) => ({
      href: el.getAttribute('href') ?? '',
      label: el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    }))
    .filter((entry) => entry.label.length > 0)
    .slice(0, 8);
  const searchBtn = doc.querySelector('button[aria-label="Search commands"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? 'Search';
  const spaceHeading = doc.querySelector('[data-testid="space-home"] h1')?.textContent?.replace(/\s+/g, ' ').trim() ?? 'Space Home';
  const spaceSub = doc.querySelector('[data-testid="space-home"] header p')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const roleBadge = doc.querySelector('[data-testid="space-role-badge"]')?.textContent?.trim() ?? '';
  const trialBadge = doc.querySelector('[data-testid="space-trial-badge"]')?.textContent?.trim() ?? '';
  const tabs = [...doc.querySelectorAll('[role="tablist"] button[role="tab"]')].map((el) => ({
    label: el.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    selected: el.getAttribute('aria-selected') === 'true',
  }));
  const joinHeading = doc.querySelector('form[aria-label="Join a company space"]')?.textContent?.includes('Join a company space')
    ? 'Join a company space'
    : '';
  const progressEl = doc.querySelector('[data-testid="space-storage-card"] [role="progressbar"]');
  const storagePct = Math.max(0, Math.min(100, Number(progressEl?.getAttribute('aria-valuenow') ?? '0')));
  const storageSummary = [...doc.querySelectorAll('[data-testid="space-storage-card"] span')]
    .map((el) => el.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' · ');
  const appCards = [...doc.querySelectorAll('[data-testid="space-apps-section"] ul[aria-label="Space apps"] li article')].map((el) => ({
    name: el.querySelector('h3')?.textContent?.trim() ?? el.textContent?.trim() ?? '',
    desc: el.querySelector('p')?.textContent?.trim() ?? '',
  }));
  const adminCard = doc.querySelector('[data-testid="space-admin-card"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const sidebarW = 208;
  const topBarH = 44;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Inter,system-ui,-apple-system,sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#0b101b"/>`,
    `<rect x="8" y="8" width="${width - 16}" height="${height - 16}" rx="12" fill="#0f172a" stroke="#334155" stroke-width="2"/>`,
    // Desktop TopBar
    `<rect x="10" y="10" width="${width - 20}" height="${topBarH}" rx="10" fill="#111827"/>`,
    `<circle cx="28" cy="32" r="5" fill="#ef4444"/><circle cx="44" cy="32" r="5" fill="#f59e0b"/><circle cx="60" cy="32" r="5" fill="#10b981"/>`,
    `<text x="84" y="36" fill="#e2e8f0" font-size="12" font-weight="600">Elanous Desktop Shell — /app/space</text>`,
    `<rect x="${width - 210}" y="20" width="180" height="24" rx="6" fill="#1e293b" stroke="#475569" stroke-width="1"/>`,
    `<text x="${width - 198}" y="36" fill="#cbd5e1" font-size="11">${esc(searchBtn.slice(0, 26))}</text>`,
    // Desktop SidebarNav rail
    `<rect x="10" y="${10 + topBarH + 2}" width="${sidebarW}" height="${height - topBarH - 22}" fill="#0d1424"/>`,
    `<text x="26" y="${10 + topBarH + 26}" fill="#64748b" font-size="10" font-weight="700">DESKTOP SHELL RAIL</text>`,
  ];

  railLinks.forEach((link, idx) => {
    const ry = 10 + topBarH + 38 + idx * 34;
    parts.push(
      `<rect x="20" y="${ry}" width="${sidebarW - 20}" height="28" rx="6" fill="#162036"/>`,
      `<text x="32" y="${ry + 18}" fill="#e2e8f0" font-size="12">${esc(link.label.slice(0, 22))}</text>`,
    );
  });

  // Main /space content inside desktop shell
  const mx = 10 + sidebarW + 24;
  const mw = width - mx - 28;
  let my = 10 + topBarH + 24;

  parts.push(
    `<text x="${mx}" y="${my + 18}" fill="#f8fafc" font-size="22" font-weight="700">${esc(spaceHeading)}</text>`,
    `<text x="${mx}" y="${my + 38}" fill="#94a3b8" font-size="12">${esc(spaceSub.slice(0, 80))}</text>`,
  );
  if (roleBadge) {
    parts.push(
      `<rect x="${mx + mw - 210}" y="${my + 4}" width="92" height="22" rx="11" fill="#1e293b" stroke="#475569"/>`,
      `<text x="${mx + mw - 164}" y="${my + 19}" text-anchor="middle" fill="#e2e8f0" font-size="11" font-weight="600">${esc(roleBadge)}</text>`,
    );
  }
  if (trialBadge) {
    parts.push(
      `<rect x="${mx + mw - 110}" y="${my + 4}" width="110" height="22" rx="11" fill="#451a03" stroke="#f59e0b"/>`,
      `<text x="${mx + mw - 55}" y="${my + 19}" text-anchor="middle" fill="#fde68a" font-size="11" font-weight="600">${esc(trialBadge.slice(0, 18))}</text>`,
    );
  }
  my += 56;

  // Space switcher tabs
  tabs.forEach((tab, idx) => {
    const tx = mx + idx * 170;
    parts.push(
      `<rect x="${tx}" y="${my}" width="160" height="30" rx="6" fill="${tab.selected ? '#2563eb' : '#1e293b'}"/>`,
      `<text x="${tx + 12}" y="${my + 19}" fill="#f8fafc" font-size="11.5" font-weight="600">${esc(tab.label.slice(0, 22))}</text>`,
    );
  });
  my += 46;

  if (joinHeading) {
    parts.push(
      `<rect x="${mx}" y="${my}" width="${mw}" height="52" rx="8" fill="#131c31" stroke="#334155"/>`,
      `<text x="${mx + 14}" y="${my + 22}" fill="#f1f5f9" font-size="12" font-weight="600">${esc(joinHeading)}</text>`,
      `<text x="${mx + 14}" y="${my + 40}" fill="#94a3b8" font-size="11">Company code join card active in desktop shell</text>`,
    );
    my += 66;
  }

  // Storage meter
  parts.push(
    `<rect x="${mx}" y="${my}" width="${mw}" height="64" rx="8" fill="#131c31" stroke="#334155"/>`,
    `<text x="${mx + 14}" y="${my + 22}" fill="#f1f5f9" font-size="12" font-weight="600">Storage Usage — ${storagePct}%</text>`,
    `<text x="${mx + 200}" y="${my + 22}" fill="#94a3b8" font-size="11">${esc(storageSummary.slice(0, 68))}</text>`,
    `<rect x="${mx + 14}" y="${my + 36}" width="${mw - 28}" height="10" rx="5" fill="#1e293b"/>`,
    `<rect x="${mx + 14}" y="${my + 36}" width="${Math.round(((mw - 28) * storagePct) / 100)}" height="10" rx="5" fill="#f59e0b"/>`,
  );
  my += 80;

  // Shared apps
  appCards.slice(0, 3).forEach((card, idx) => {
    const cy = my + idx * 54;
    parts.push(
      `<rect x="${mx}" y="${cy}" width="${mw}" height="46" rx="8" fill="#131c31" stroke="#334155"/>`,
      `<text x="${mx + 14}" y="${cy + 20}" fill="#f8fafc" font-size="12" font-weight="600">${esc(card.name)}</text>`,
      `<text x="${mx + 14}" y="${cy + 36}" fill="#94a3b8" font-size="11">${esc(card.desc.slice(0, 82))}</text>`,
    );
  });
  my += Math.max(1, Math.min(3, appCards.length)) * 54 + 10;

  if (adminCard) {
    parts.push(
      `<rect x="${mx}" y="${my}" width="${mw}" height="46" rx="8" fill="#172554" stroke="#3b82f6"/>`,
      `<text x="${mx + 14}" y="${my + 27}" fill="#dbeafe" font-size="11.5" font-weight="600">${esc(adminCard.slice(0, 88))}</text>`,
    );
  }

  parts.push('</svg>');
  return parts.join('');
}

interface ReactLike {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
  act(fn: () => void | Promise<void>): Promise<void>;
}
interface ReactRootLike {
  render(node: unknown): void;
  unmount(): void;
}
interface ReactDomClientLike {
  createRoot(el: Element): ReactRootLike;
}
interface ContextLike<T = unknown> {
  Provider: unknown;
  _currentValue?: T;
}

async function mountSpaceInsideShell(options: {
  userAgent: string;
  snapshot: SpaceHomeSnapshot;
  runChecks: (ctx: {
    doc: Document;
    window: ReturnType<typeof parseHTML>['window'];
    act: (fn: () => void | Promise<void>) => Promise<void>;
    settle: () => Promise<void>;
  }) => Promise<void>;
}) {
  const React = requirePwa('react') as ReactLike;
  const { act } = React;
  const { createRoot } = requirePwa('react-dom/client') as ReactDomClientLike;
  const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime') as {
    AppRouterContext: ContextLike;
  };
  const { PathnameContext } = requirePwa('next/dist/shared/lib/hooks-client-context.shared-runtime') as {
    PathnameContext: ContextLike<string>;
  };

  const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
  const themeModule = '../../../../apps/pwa/src/components/providers/ThemeProvider.tsx';
  const shellModule = '../../../../apps/pwa/src/components/shell/AppShell.tsx';
  const spacePageModule = '../../../../apps/pwa/src/app/space/page.tsx';
  const debugModule = '../../../../apps/pwa/src/lib/debug.js';

  const { DaemonContext } = (await import(providerModule)) as {
    DaemonContext: ContextLike;
  };
  const { ThemeProvider } = (await import(themeModule)) as {
    ThemeProvider: unknown;
  };
  const { AppShell } = (await import(shellModule)) as {
    AppShell: unknown;
  };
  const { default: SpaceHomePage } = (await import(spacePageModule)) as {
    default: unknown;
  };
  const { setDebugEnabled, _resetDebugForwarderForTest } = (await import(debugModule)) as {
    setDebugEnabled: (value: boolean) => void;
    _resetDebugForwarderForTest: () => void;
  };

  const store = new Map<string, string>([['elanous.pwa.debug.forward', 'off']]);
  const dom = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const win = dom.window as unknown as Record<string, unknown>;
  const localStorageStub = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const sessionStorageStub = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  };
  const navigatorStub = { userAgent: options.userAgent, standalone: false };
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, writable: true, value: DESKTOP_WIDTH });
  Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: localStorageStub });
  Object.defineProperty(dom.window, 'sessionStorage', { configurable: true, value: sessionStorageStub });
  Object.defineProperty(dom.window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  Object.defineProperty(dom.window, 'location', {
    configurable: true,
    value: {
      search: '',
      pathname: '/app/space/',
      href: 'http://127.0.0.1:4199/app/space/',
      assign() {},
    },
  });
  Object.defineProperty(dom.window, 'navigator', { configurable: true, value: navigatorStub });
  if (typeof win.requestAnimationFrame !== 'function') {
    win.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
    win.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id);
  }

  const prev = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement'),
    Node: Object.getOwnPropertyDescriptor(globalThis, 'Node'),
    Event: Object.getOwnPropertyDescriptor(globalThis, 'Event'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
    requestAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancelAnimationFrame: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
    actEnv: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
  };

  const setGlobal = (key: string, val: unknown) => {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: val });
  };
  const restoreGlobal = (key: string, desc: PropertyDescriptor | undefined) => {
    if (desc) Object.defineProperty(globalThis, key, desc);
    else delete (globalThis as Record<string, unknown>)[key];
  };

  setDebugEnabled(false);
  _resetDebugForwarderForTest();
  setGlobal('window', dom.window);
  setGlobal('document', dom.window.document);
  setGlobal('HTMLElement', dom.window.HTMLElement);
  setGlobal('Node', dom.window.Node);
  setGlobal('Event', dom.window.Event);
  setGlobal('navigator', navigatorStub);
  setGlobal('localStorage', localStorageStub);
  setGlobal('sessionStorage', sessionStorageStub);
  setGlobal('requestAnimationFrame', win.requestAnimationFrame);
  setGlobal('cancelAnimationFrame', win.cancelAnimationFrame);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);

  const fetchJson = async (path: string) => {
    if (path === '/v1/space/home') return options.snapshot;
    if (path === '/v1/desktop/home') return { needsYou: { ok: true, items: [] }, projects: [] };
    if (path === '/v1/decisions/open') return { decisions: [] };
    if (path === '/v1/skills/problems') return { items: [], problems: [] };
    if (path === '/v1/sessions') return { sessions: [] };
    if (path === '/v1/projects') return { projects: [] };
    if (path === '/v1/apps') return { apps: [] };
    return {};
  };
  const daemonValue = {
    client: {
      fetchJson,
      fetchResponse: async (path: string) =>
        new Response(JSON.stringify(await fetchJson(path)), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      baseUrl: 'http://127.0.0.1:4199',
    },
    config: { baseUrl: 'http://127.0.0.1:4199', token: 'sim-ent-space-home-token', provider: 'codex' },
    setConfig: () => {},
    sessionId: 'sim-space-sess-1',
    setSessionId: () => {},
  };
  const routerValue = {
    push() {},
    replace() {},
    refresh() {},
    back() {},
    forward() {},
    prefetch() {},
  };

  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });
    }
  };

  try {
    await act(async () => {
      root.render(
        React.createElement(
          DaemonContext.Provider,
          { value: daemonValue },
          React.createElement(
            ThemeProvider,
            null,
            React.createElement(
              PathnameContext.Provider,
              { value: '/space/' },
              React.createElement(
                AppRouterContext.Provider,
                { value: routerValue },
                React.createElement(
                  AppShell,
                  { activity: { kind: 'quiet' } },
                  React.createElement(SpaceHomePage, null),
                ),
              ),
            ),
          ),
        ),
      );
    });
    await settle();
    await options.runChecks({
      doc: dom.window.document as unknown as Document,
      window: dom.window,
      act: async (fn) => { await act(fn); },
      settle,
    });
  } finally {
    await act(async () => { root.unmount(); });
    _resetDebugForwarderForTest();
    setDebugEnabled(true);
    restoreGlobal('window', prev.window);
    restoreGlobal('document', prev.document);
    restoreGlobal('HTMLElement', prev.HTMLElement);
    restoreGlobal('Node', prev.Node);
    restoreGlobal('Event', prev.Event);
    restoreGlobal('navigator', prev.navigator);
    restoreGlobal('localStorage', prev.localStorage);
    restoreGlobal('sessionStorage', prev.sessionStorage);
    restoreGlobal('requestAnimationFrame', prev.requestAnimationFrame);
    restoreGlobal('cancelAnimationFrame', prev.cancelAnimationFrame);
    if (prev.actEnv === undefined) delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    else (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prev.actEnv;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-SPACE-HOME',
  title: 'Space home renders at /space on desktop and PWA inside the desktop shell',
  async run(ctx) {
    const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
    const check = (name: string, ok: boolean, observed: unknown) => {
      checks.push({ name, ok, observed });
      ctx.recorder.event('enterprise.space_home.check', { name, ok, observed });
    };

    // 1. Seed fake device fixtures inside ctx.universeRoot (static PWA export + daemon origin + Space snapshot)
    const daemonOrigin = 'http://127.0.0.1:4199';
    const pwaOutDir = join(ctx.universeRoot, 'pwa-out');
    const spaceHtmlDir = join(pwaOutDir, 'space');
    mkdirSync(spaceHtmlDir, { recursive: true });
    const exportedSpaceHtml = '<!doctype html><html><head><title>Elanous Space</title></head><body><main data-route="/space">Space Home</main></body></html>';
    writeFileSync(join(spaceHtmlDir, 'index.html'), exportedSpaceHtml, 'utf8');
    writeFileSync(join(pwaOutDir, '404.html'), '<!doctype html><html><body>Not Found</body></html>', 'utf8');
    writeFileSync(
      join(ctx.universeRoot, 'desktop-device.json'),
      JSON.stringify({ daemonOrigin, route: '/space', seed: ctx.seed }, null, 2),
      'utf8',
    );

    const dayMs = 86_400_000;
    const trialEndsAt = new Date(Date.now() + 14 * dayMs).toISOString();
    const snapshot: SpaceHomeSnapshot = {
      defaultSpaceId: 'personal',
      spaces: [
        {
          id: 'personal',
          kind: 'personal',
          slug: 'personal',
          displayName: 'Personal Space',
          storage: { usedBytes: 120 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024 },
          apps: [
            {
              slug: 'memo-board',
              name: 'Memo Board',
              description: 'Personal notes dashboard',
              href: 'https://memo-board--alex.elanous.app',
              kind: 'web-app',
              status: 'live',
              sharedScope: 'private',
            },
          ],
        },
        {
          id: 'org_acme',
          kind: 'org',
          slug: 'acme-studio',
          displayName: 'Acme Studio',
          role: 'org-admin',
          plan: 'enterprise-trial',
          status: 'active',
          trialEndsAt,
          storage: { usedBytes: 922 * 1024 * 1024, limitBytes: 1024 * 1024 * 1024 },
          apps: [
            {
              slug: 'booth-planner',
              name: 'Booth Planner',
              description: 'Shared team booth layout app',
              href: 'https://booth-planner--acme-studio.elanous.app',
              kind: 'web-app',
              status: 'live',
              sharedScope: 'org',
            },
          ],
        },
      ],
    };
    writeFileSync(join(ctx.universeRoot, 'space-home.json'), JSON.stringify(snapshot, null, 2), 'utf8');

    // 2. Real Desktop Menu (graphs/policies/desktop-menu-tree.yaml through src/maturity/desktop-menu-tree.ts)
    const menuTree = parseDesktopMenuTree(
      parseYaml(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-menu-tree.yaml'), 'utf8')),
    );
    const spaceMenuItem = menuTree.menu
      .filter((item) => desktopEntryShown(item, { advanced: false }))
      .find((item) => item.route === '/space');
    const spaceGrade = maturityOn('/space', 'desktop');
    check(
      'Desktop menu exposes Space at /space (CmdOrCtrl+2) at a stable grade',
      spaceMenuItem?.label === 'Space' && spaceMenuItem?.accelerator === 'CmdOrCtrl+2' && spaceGrade === 'stable',
      { spaceMenuItem, spaceGrade },
    );
    ctx.recorder.step('desktop-menu-space-route', 1);

    // 3. Real Nexus HTTP static handler serves the same /app/space route for Desktop & PWA
    const desktopUrl = new URL(`${daemonOrigin}/app/space`);
    const pwaUrl = new URL(`${daemonOrigin}/app/space/`);
    const desktopRouteRes = pathMatchesStaticPrefix(desktopUrl.pathname)
      ? handleStaticAppRequest(desktopUrl, { staticDir: pwaOutDir })
      : new Response('not-matched', { status: 404 });
    const desktopHtml = await desktopRouteRes.text();
    const pwaRouteRes = pathMatchesStaticPrefix(pwaUrl.pathname)
      ? handleStaticAppRequest(pwaUrl, { staticDir: pwaOutDir })
      : new Response('not-matched', { status: 404 });
    const pwaHtml = await pwaRouteRes.text();
    check(
      'Nexus static handler serves /app/space and /app/space/ from the same exported /space route',
      desktopRouteRes.status === 200
        && pwaRouteRes.status === 200
        && desktopHtml === exportedSpaceHtml
        && pwaHtml === exportedSpaceHtml,
      { desktopStatus: desktopRouteRes.status, pwaStatus: pwaRouteRes.status, sameBody: desktopHtml === pwaHtml },
    );
    ctx.recorder.step('static-route-served', 2);

    // 4. Real AppShell + SpaceHomePage rendered inside Desktop shell (Electron UA) & PNG capture
    const shotPath = join(ctx.universeRoot, 'space-desktop-shell.png');
    await mountSpaceInsideShell({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Electron/37.2.0 Chrome/138.0.0.0 Safari/537.36',
      snapshot,
      async runChecks({ doc, window, act, settle }) {
        // The palette chip is shown in Full view; exercise the shell's real view switch.
        await act(() => { window.dispatchEvent(new window.Event('elanous:desktop-view-toggle')); });
        await settle();
        const header = doc.querySelector('header');
        const rawRailLinks = [...doc.querySelectorAll('aside nav a')].map((a) => a.getAttribute('href') ?? '');
        const railLinks = rawRailLinks.map((href) => href.replace(/^\/app(?=\/)/, '').replace(/\/+$/, '').split('?')[0]!.replace(/\/+$/, ''));
        const cmdPaletteBtn = doc.querySelector('button[aria-label="Search commands"]');
        const joinForm = doc.querySelector('form[aria-label="Join a company space"]');
        const spaceHome = doc.querySelector('[data-testid="space-home"]');
        const insideMain = Boolean(doc.querySelector('main [data-testid="space-home"]'));
        check(
          '/space renders inside the desktop AppShell with desktop rail, command palette, and company join form',
          Boolean(header)
            && railLinks.includes('/home')
            && railLinks.includes('/chat')
            && railLinks.includes('/settings')
            && Boolean(cmdPaletteBtn)
            && Boolean(joinForm)
            && Boolean(spaceHome)
            && insideMain,
          { hasHeader: Boolean(header), railLinks: rawRailLinks.slice(0, 6), hasCmdPalette: Boolean(cmdPaletteBtn), hasJoinForm: Boolean(joinForm), insideMain },
        );

        const orgTab = doc.querySelector('[data-testid="space-tab-org_acme"]') as HTMLButtonElement | null;
        await act(() => { orgTab?.click(); });
        await settle();

        const heading = doc.querySelector('[data-testid="space-home"] h1')?.textContent?.trim();
        const roleBadge = doc.querySelector('[data-testid="space-role-badge"]')?.textContent?.trim();
        const trialBadge = doc.querySelector('[data-testid="space-trial-badge"]')?.textContent?.trim();
        const storagePct = doc.querySelector('[data-testid="space-storage-card"] [role="progressbar"]')?.getAttribute('aria-valuenow');
        const appsText = doc.querySelector('[data-testid="space-apps-section"]')?.textContent ?? '';
        const runBtn = doc.querySelector('[data-testid="app-run-booth-planner"]');
        const adminCard = doc.querySelector('[data-testid="space-admin-card"]')?.textContent ?? '';

        check(
          'Desktop shell /space switches to enterprise Org Space with storage bar, trial badge, shared app, and org admin card',
          heading === 'Acme Studio'
            && roleBadge === 'Org Admin'
            && Boolean(trialBadge?.includes('Free Trial'))
            && storagePct === '90'
            && appsText.includes('Booth Planner')
            && Boolean(runBtn)
            && adminCard.includes('Org Admin'),
          { heading, roleBadge, trialBadge, storagePct, hasBoothPlanner: appsText.includes('Booth Planner'), hasRunBtn: Boolean(runBtn), hasAdminCard: adminCard.includes('Org Admin') },
        );

        const svg = buildSpaceDesktopShellSvg(doc);
        const png = await renderSvgToPngIsolated(svg);
        if (png) writeFileSync(shotPath, png);
      },
    });

    const pngExists = existsSync(shotPath);
    const pngBytes = pngExists ? readFileSync(shotPath) : Buffer.alloc(0);
    const pngMagic = pngBytes.subarray(0, 8).toString('hex');
    const pngHeaderBytes = PNG_MAGIC_HEX.length / 2;
    check(
      'Desktop shell /space capture produces a valid non-empty PNG screenshot',
      pngExists && pngMagic === PNG_MAGIC_HEX && pngBytes.length > pngHeaderBytes,
      { path: 'space-desktop-shell.png', bytes: pngBytes.length, magic: pngMagic },
    );
    ctx.recorder.step('desktop-shell-screenshot', 3);
    ctx.recorder.event('enterprise.space_home.screenshot', { screenshot: 'space-desktop-shell.png', bytes: pngBytes.length });

    // 5. Real AppShell + SpaceHomePage rendered in PWA browser mode on the same /space route
    await mountSpaceInsideShell({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/138.0.0.0 Safari/537.36',
      snapshot,
      async runChecks({ doc }) {
        const pwaMain = doc.querySelector('main [data-testid="space-home"]');
        const pwaHeading = pwaMain?.querySelector('h1')?.textContent?.trim();
        const pwaOrgTab = doc.querySelector('[data-testid="space-tab-org_acme"]');
        const pwaAppsText = doc.querySelector('[data-testid="space-apps-section"]')?.textContent ?? '';
        const pwaMemoRun = doc.querySelector('[data-testid="app-run-memo-board"]');
        const noDesktopPalette = doc.querySelector('button[aria-label="Search commands"]') === null;
        const noDesktopJoinForm = doc.querySelector('form[aria-label="Join a company space"]') === null;
        check(
          'PWA renders the same /space home route inside AppShell without desktop-only chrome',
          Boolean(pwaMain)
            && pwaHeading === 'Personal Space'
            && Boolean(pwaOrgTab)
            && pwaAppsText.includes('Memo Board')
            && Boolean(pwaMemoRun)
            && noDesktopPalette
            && noDesktopJoinForm,
          { pwaHeading, hasOrgTab: Boolean(pwaOrgTab), hasMemoApp: pwaAppsText.includes('Memo Board'), noDesktopPalette, noDesktopJoinForm },
        );
      },
    });

    const failed = checks.find((c) => !c.ok);
    if (failed) {
      return { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` };
    }
    ctx.recorder.event('simkit.metric', {
      checks: checks.length,
      screenshot: 'space-desktop-shell.png',
      screenshotBytes: pngBytes.length,
    });
    return { ok: true };
  },
}];
