// DESKTOP-RAIL-EMOJI-MENU — the real SidebarNav in a desktop window (Electron user agent): the rail is the policy's ten
// emoji rows in order, Rooms is inert (click and Enter do nothing), older destinations open from inside their rail item,
// and the keyboard walks the rows in the same order. Only the router and the daemon client are stood in for.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { SidebarNav } from './SidebarNav';
import { featureTable } from '../../../../../src/members/feature-access-rules';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const pushes: string[] = [];
const asked: string[] = []; // what the page asked its window for
const mapStorage = () => {
  const memory = new Map<string, string>();
  return { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); }, clear: () => memory.clear() };
};

beforeEach(async () => {
  pushes.length = 0;
  asked.length = 0;
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { open: (url: string) => { asked.push(url); return null; }, localStorage: mapStorage(), sessionStorage: mapStorage(), innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', protocol: 'https:', hostname: 'app.elanous.local', port: '', href: 'https://app.elanous.local/app/home/', pathname: '/app/home/' } });
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.7 Chrome/138.0.7204.97 Electron/37.2.0', platform: 'MacIntel' } });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  Object.assign(globalThis, originals);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = originals.act;
});

async function mount(path: string): Promise<void> {
  const client = { fetchJson: async () => ({ decisions: [] }) } as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: null, setSessionId: () => {} };
  const router = { push: (href: string) => { pushes.push(href); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  await act(async () => root.render(
    createElement(PathnameContext.Provider, { value: path },
      createElement(AppRouterContext.Provider, { value: router },
        createElement(DaemonContext.Provider, { value: daemon as never }, createElement(SidebarNav))))));
}

const rows = () => [...host.querySelectorAll('[data-rail-row]')].map((li) => li.getAttribute('data-rail-row'));
const row = (id: string) => host.querySelector<HTMLElement>(`[data-el="desktop.rail.${id}"]`)!;

test('the desktop rail is the line-icon rows in order — Home · Chat · Bots · Terminal · Browser · Design · Rooms · Saved · Apps · Utilities · Automations · Settings', async () => {
  await mount('/home/');
  // Showing the rail only asks where the work runs; it opens no other working place.
  expect(asked).toEqual(['elanous://working-place/status']);
  expect(rows()).toEqual(['home', 'chats', 'bots', 'terminal', 'browser', 'design', 'rooms', 'saved', 'apps', 'utilities', 'automations', 'settings']);
  // One line icon each, no emoji in a menu (DESIGN.md «Icons»).
  expect(rows().map((id) => row(id!).querySelectorAll('svg[data-rail-icon]').length)).toEqual(rows().map(() => 1));
  expect(host.querySelector('[data-rail-emoji]')).toBeNull();
  expect(rows().map((id) => row(id!).textContent?.replace(/[^A-Za-z]/g, '').replace(/B$/, ''))).toEqual(['Home', 'Chat', 'Bots', 'Terminal', 'Browser', 'Design', 'Rooms', 'Saved', 'Apps', 'Utilities', 'Automations', 'Settings']);
  expect(host.textContent?.toLowerCase()).not.toContain('coming soon');
  // The old Overview/Work/Copilot rows are gone from the top level (kept inside Home).
  expect(host.querySelector('[data-el="desktop.rail.overview"]')).toBeNull();
  // Keyboard: every row is a link or a button, in rail order (Tab walks them top to bottom).
  expect(rows().map((id) => row(id!).tagName.toLowerCase())).toEqual(['a', 'a', 'a', 'a', 'button', 'a', 'a', 'a', 'a', 'a', 'a', 'a']);
  expect(row('home').getAttribute('aria-current')).toBe('page');
});

test('Rooms opens its page from the rail', async () => {
  await mount('/home/');
  expect(row('rooms').getAttribute('aria-disabled')).toBeNull();
  expect(row('rooms').getAttribute('href')).toBe('/rooms');
});

test('older destinations open from inside their rail item (Figma E): Home → Overview · Work · Copilot, Apps → Agents, Settings → Space, Chat → Project', async () => {
  await mount('/home/');
  const inside = (id: string) => [...host.querySelectorAll(`[data-el^="desktop.rail.${id}.inside."]`)].map((a) => [a.getAttribute('data-el')!.split('.').pop(), a.getAttribute('href')]);
  expect(inside('home')).toEqual([['overview', '/overview'], ['work', '/work'], ['copilot', '/copilot']]);
  // Closed rows do not spill their inside list on the rail.
  expect(inside('apps')).toEqual([]);
  await act(async () => { root.unmount(); });
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
  await mount('/overview/');
  // Overview lights Home (its owner), and itself inside.
  expect(row('home').getAttribute('aria-current')).toBe('page');
  expect(host.querySelector('[data-el="desktop.rail.home.inside.overview"]')?.getAttribute('aria-current')).toBe('page');
  for (const [path, owner, child, href] of [['/agents/', 'apps', 'agents', '/agents'], ['/space/', 'settings', 'space', '/space'], ['/project/', 'chats', 'project', '/project']] as const) {
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    await mount(path);
    expect(row(owner).getAttribute('aria-current')).toBe('page');
    expect(host.querySelector(`[data-el="desktop.rail.${owner}.inside.${child}"]`)?.getAttribute('href')).toBe(href);
  }
});

test('Utilities opens the first utility and lists the registry inside; Automations is a screen of its own', async () => {
  await mount('/utility/');
  expect(row('utilities').getAttribute('href')).toMatch(/^\/utility\/?\?id=/);
  expect(row('utilities').getAttribute('aria-current')).toBe('page');
  // 출처: #44158 — «at least one older destination inside Utilities» is a presence check, not a size bound
  expect(host.querySelectorAll('[data-el^="desktop.rail.utilities.inside."]').length).toBeGreaterThan(0);
  expect(row('automations').getAttribute('href')).toBe('/automations');
});

test('a hidden utility is removed from its rail link and inside list', async () => {
  const feature = featureTable.find((item) => item.id === 'absorb')!;
  const previous = feature.state;
  feature.state = 'hidden';
  try {
    await mount('/utility/');
    expect(row('utilities').getAttribute('href')).not.toContain('id=absorb');
    expect(host.querySelector('[data-el="desktop.rail.utilities.inside.absorb"]')).toBeNull();
  } finally { feature.state = previous; }
});

test('a real click walk over the rendered rail: every enabled row navigates to its page, Browser asks for the browser, Rooms opens', async () => {
  await mount('/home/');
  const walk: string[] = [];
  for (const id of rows()) {
    pushes.length = 0;
    const el = row(id!);
    await act(async () => { el.click(); });
    // A link row: the anchor's destination (the click is the browser's own navigation); an action: the router call.
    const outcome = pushes[0] ? `push:${pushes[0]}` : el.getAttribute('aria-disabled') === 'true' ? 'nothing' : el.tagName === 'A' ? `href:${el.getAttribute('href')}` : 'nothing';
    walk.push(`${id} → ${outcome}`);
  }
  expect(walk).toEqual([
    'home → href:/home', 'chats → href:/chat?mode=chat', 'bots → href:/bots', 'terminal → href:/term', 'browser → push:/chat', 'design → href:/design', 'rooms → href:/rooms',
    'saved → href:/saved', 'apps → href:/apps', 'utilities → href:/utility?id=absorb', 'automations → href:/automations', 'settings → href:/settings',
  ]);
  // The Browser click left the one-shot request the cells page takes.
  expect(window.sessionStorage.getItem('elanous.cells.rail-browser')).toBe('open');
});

test('Labs and Hidden (web shell preferences) never add rows under the desktop rail', async () => {
  window.localStorage.setItem('elanous.nav.showLabs', '1');
  window.localStorage.setItem('elanous.nav.showHidden', '1');
  await mount('/home/');
  expect(rows()).toEqual(['home', 'chats', 'bots', 'terminal', 'browser', 'design', 'rooms', 'saved', 'apps', 'utilities', 'automations', 'settings']);
  expect([...host.querySelectorAll('nav a')].every((a) => a.closest('[data-rail-row], [data-el="desktop.rail.page"]'))).toBe(true);
});

test('browser handoff shows My turn badge on the Browser rail item and clears when done', async () => {
  await mount('/home/');
  expect(row('browser').querySelector('[data-browser-turn-badge]')).toBeNull();
  await act(async () => {
    window.dispatchEvent(new CustomEvent('elanous:browser-turn', { detail: { turn: 'Your turn: sign in here, then press Done' } }));
  });
  expect(row('browser').getAttribute('data-browser-turn')).toBe('1');
  expect(row('browser').querySelector('[data-browser-turn-badge]')?.textContent).toBe('My turn');
  await act(async () => {
    window.dispatchEvent(new CustomEvent('elanous:browser-turn', { detail: { turn: null } }));
  });
  expect(row('browser').querySelector('[data-browser-turn-badge]')).toBeNull();
});

test('Bots has its own row on the rail, lit also on a bot detail page', async () => {
  await mount('/bots/detail/');
  expect(row('bots').getAttribute('href')).toBe('/bots');
  expect(row('bots').getAttribute('aria-current')).toBe('page');
  expect(row('bots').querySelectorAll('svg[data-rail-icon]')).toHaveLength(1);
});

test('LEFT-MENU-CALM-SCROLL: only the names scroll; the sign-in place and Settings stay in sight, and no scroller lies around them', async () => {
  await mount('/home/');
  const scroll = host.querySelector('[data-el="desktop.rail.scroll"]')!;
  const inside = [...scroll.querySelectorAll('[data-rail-row]')].map((li) => li.getAttribute('data-rail-row'));
  expect(inside).toContain('home');
  expect(inside).toContain('automations');
  expect(inside).not.toContain('settings');
  expect(scroll.querySelector('[data-el="desktop.rail.sign-in"]')).toBeNull();
  for (let at = row('settings').parentElement; at; at = at.parentElement) expect(at.getAttribute('class') ?? '').not.toMatch(/overflow-(y-)?(auto|scroll)|calm-scroll/);
});
