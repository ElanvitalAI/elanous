// The real PWA shell in a fake desktop page, used by the desktop sign-in SimKit scene.
import assert from 'node:assert/strict';
import type { JSDOM } from 'jsdom';
import { createElement, act } from 'react';
import { createRoot } from 'react-dom/client';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { AppShell } from '../components/shell/AppShell';
import { DaemonContext } from '../components/providers/DaemonProvider';
import { ThemeProvider } from '../components/providers/ThemeProvider';
import { DaemonClient } from '../lib/daemon-client';
export async function checkRealDesktopShell(page: { dom: JSDOM; navigate(path: string): Promise<void>; click(selector: string): Promise<void> }): Promise<{ signedOutRoutes: number; signedInRoutes: number; foldedControl: string | null }> {
  const { dom } = page;
  const win = dom.window;
  const host = win.document.createElement('div');
  win.document.body.prepend(host);
  Object.defineProperty(win, 'matchMedia', { value: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) });
  const names = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of names) {
    const value = name === 'IS_REACT_ACT_ENVIRONMENT' ? true : (win as unknown as Record<string, unknown>)[name];
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  const root = createRoot(host);
  const config = { baseUrl: '', token: '', provider: '' };
  const daemon = { config, client: new DaemonClient(config), sessionId: 's', setSessionId() {}, setConfig() {} };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  try {
    const routes = ['/chat', '/rooms', '/live-run', '/board', '/term', '/editor', '/apps', '/design', '/vault', '/voice-notes', '/settings', '/credentials'];
    let signedOutRoutes = 0, signedInRoutes = 0;
    for (const path of routes) {
      win.history.replaceState({}, '', `/app${path}`);
      await act(async () => root.render(createElement(PathnameContext.Provider, { value: path },
        createElement(AppRouterContext.Provider, { value: router },
          createElement(DaemonContext.Provider, { value: daemon }, createElement(ThemeProvider, null,
            createElement(AppShell, { activity: { kind: 'quiet' }, children: createElement('p', null, `screen ${path}`) })))))));
      await page.navigate(`/app${path}`);
      assert.equal(win.document.querySelector('#elanous-desktop-sign-in a[href="elanous://member/sign-in"]')?.getAttribute('aria-label'), 'Sign in');
      assert.equal(win.document.querySelector('#elanous-desktop-sign-in a[aria-label="Sign in"]')?.getAttribute('href'), 'elanous://member/sign-in');
      assert.equal(win.document.querySelector('main')?.textContent?.includes(`screen ${path}`), true);
      signedOutRoutes++;
    }
    const toggle = win.document.querySelector('button[aria-label="open menu"], button[aria-label="close menu"]') as HTMLButtonElement | null;
    assert.ok(toggle, 'real AppShell sidebar toggle exists');
    await act(async () => toggle.click());
    assert.equal(win.localStorage.getItem('elanous.pwa.sidebarOpen'), '1');
    await act(async () => toggle.click());
    assert.equal(win.localStorage.getItem('elanous.pwa.sidebarOpen'), '0');
    assert.equal(win.document.querySelector('#elanous-desktop-sign-in a[href="elanous://member/sign-in"]')?.getAttribute('aria-label'), 'Sign in');
    const foldedControl = win.document.querySelector('#elanous-desktop-sign-in a[href="elanous://member/sign-in"]')?.textContent ?? null;
    await page.click('a[href="elanous://member/sign-in"]');
    assert.equal(win.document.querySelector('#elanous-desktop-sign-in a')?.getAttribute('aria-label'), 'Account');
    assert.equal(win.document.querySelector('#elanous-desktop-sign-in a')?.getAttribute('href'), 'elanous://settings/account');
    for (const path of routes) {
      await act(async () => root.render(createElement(PathnameContext.Provider, { value: path },
        createElement(AppRouterContext.Provider, { value: router },
          createElement(DaemonContext.Provider, { value: daemon }, createElement(ThemeProvider, null,
            createElement(AppShell, { activity: { kind: 'quiet' }, children: createElement('p', null, `screen ${path}`) })))))));
      await page.navigate(`/app${path}`);
      assert.equal(win.document.querySelector('#elanous-desktop-sign-in a[aria-label="Account"]')?.getAttribute('href'), 'elanous://settings/account');
      assert.equal(win.document.querySelector('main')?.textContent?.includes(`screen ${path}`), true);
      signedInRoutes++;
    }
    await page.click('a[href="elanous://settings/account"]');
    return { signedOutRoutes, signedInRoutes, foldedControl };
  } finally {
    await act(async () => root.unmount());
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
    dom.window.close();
  }
}
