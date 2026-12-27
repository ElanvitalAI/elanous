// WORK-SCREEN-SPEAKS-KOREAN — the terminal screen, the side panel and the browser bar have no English words in the Korean app.
// Real: CellShell + ChatConversationList in terminal mode, right-panel-strip.html, browser-toolbar.html + browser-toolbar/*.js.
// Fake: linkedom/jsdom window, daemon client, Electron main cells wire.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { ChatConversationList } from '../../../../apps/pwa/src/components/chat/ChatConversationList';
import { CellShell } from '../../../../apps/pwa/src/components/cells/CellShell';
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '../../../../apps/pwa/src/lib/cell-layout';
import { _resetSessionsServiceSingletonForTest, getSessionsService } from '../../../../apps/pwa/src/lib/sessions-service';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwa('react');
const { createRoot } = pwa('react-dom/client');

const DESKTOP_SRC = join(import.meta.dir, '../../../../apps/desktop/src');

const TOOLBAR_SCRIPTS = [
  'bridge.js',
  'address.js',
  'bookmarks.js',
  'navigation.js',
  'handoff.js',
  'spaces.js',
  'tabs.js',
  'find.js',
  'permissions.js',
  'pick-styles.js',
  'guided-tour.js',
  'form-fill.js',
] as const;

export type WorkScreenLocale = 'ko-KR' | 'en-US';

export interface WorkScreenSurfaceWords {
  readonly terminalScreen: readonly string[];
  readonly panelStrip: readonly string[];
  readonly browserBar: readonly string[];
}

export interface WorkScreenEnglishReport {
  readonly terminalScreen: readonly string[];
  readonly panelStrip: readonly string[];
  readonly browserBar: readonly string[];
}

/** Listed English words that must not appear in the Korean app on each surface. */
export const LISTED_ENGLISH_WORDS: Readonly<{
  terminalScreen: readonly string[];
  panelStrip: readonly string[];
  browserBar: readonly string[];
}> = {
  terminalScreen: [
    'Chat', 'Terminal', 'New terminal', 'New chat', 'New project', 'Search chats', 'No chats yet',
    'Browser', 'Files', 'Conductor', 'Summary', 'Send', 'Hide the left side', 'Hide the right side',
    'Open the browser as a cell', 'Open the files as a cell', 'New terminal cell',
  ],
  panelStrip: [
    'Side panel', 'Browser', 'My turn', 'Files', 'Work', 'Split', 'Tabs',
    'Close the browser', 'Close the files', 'Close Work', 'Close all side panels', 'Organ live',
  ],
  browserBar: [
    'Search or enter address', 'Address', 'Take over', 'Stop', 'Done', 'Reload',
    'Save this sign-in to the Elanous vault?', 'Save', 'Not now', 'Never for this site', 'OK',
    'Use my sign-in', 'Let the agent take over', 'Find in page', 'Allow', 'Block',
    'Search bookmarks', 'Agent', 'Computed styles', 'Copy as CSS', 'Copy as tokens',
    'New tab', 'Close browser', 'Next', 'Show me',
  ],
};

function collectDomWords(root: { childNodes?: Iterable<unknown>; nodeType?: number; nodeValue?: string | null; tagName?: string; getAttribute?: (name: string) => string | null }): string[] {
  const words: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const text = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    words.push(text);
  };
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const n = node as { nodeType?: number; nodeValue?: string | null; tagName?: string; getAttribute?: (name: string) => string | null; childNodes?: Iterable<unknown> };
    if (n.nodeType === 3) {
      push(n.nodeValue);
      return;
    }
    if (n.tagName === 'SCRIPT' || n.tagName === 'STYLE') return;
    if (typeof n.getAttribute === 'function') {
      for (const attr of ['title', 'aria-label', 'placeholder']) push(n.getAttribute(attr));
    }
    if (n.childNodes) for (const child of n.childNodes) walk(child);
  };
  walk(root);
  return words;
}

/** Find any listed English words present in the rendered surface words. */
export function findListedEnglishWords(words: readonly string[], listed: readonly string[]): string[] {
  const found: string[] = [];
  for (const english of listed) {
    if (words.some((w) => w === english || w.includes(english))) found.push(english);
  }
  return found;
}

/** Report any listed English words found in Korean mode across all three surfaces. */
export function reportListedEnglishInKorean(ko: WorkScreenSurfaceWords): WorkScreenEnglishReport {
  return {
    terminalScreen: findListedEnglishWords(ko.terminalScreen, LISTED_ENGLISH_WORDS.terminalScreen),
    panelStrip: findListedEnglishWords(ko.panelStrip, LISTED_ENGLISH_WORDS.panelStrip),
    browserBar: findListedEnglishWords(ko.browserBar, LISTED_ENGLISH_WORDS.browserBar),
  };
}

function mapStorage(): Storage {
  const memory = new Map<string, string>();
  return {
    get length() { return memory.size; },
    key: (i: number) => [...memory.keys()][i] ?? null,
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => { memory.set(k, v); },
    removeItem: (k: string) => { memory.delete(k); },
    clear: () => memory.clear(),
  };
}

/** Render the desktop terminal screen (CellShell + ChatConversationList in terminal mode) in the given locale. */
export async function renderTerminalScreenWords(locale: WorkScreenLocale): Promise<string[]> {
  const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'localStorage', 'sessionStorage', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const localStorage = mapStorage();
  const sessionStorage = mapStorage();
  Object.assign(window, {
    localStorage,
    sessionStorage,
    innerWidth: 1440,
    history: { replaceState: () => undefined, pushState: () => undefined, state: null },
    location: { search: '?mode=terminal', href: 'http://localhost/app/chat/?mode=terminal', origin: 'http://localhost', pathname: '/app/chat/', assign: () => undefined },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  class NoResize { observe() {} disconnect() {} }

  const policy = cellLayoutPolicy();
  saveCellState(localStorage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'term-cell', kind: 'terminal', terminalId: 'term-1', launcher: 'shell' }, policy));

  put('IS_REACT_ACT_ENVIRONMENT', true);
  put('window', window);
  put('document', window.document);
  put('HTMLElement', window.HTMLElement);
  put('Node', window.Node);
  put('Event', window.Event);
  put('CustomEvent', window.CustomEvent);
  put('localStorage', localStorage);
  put('sessionStorage', sessionStorage);
  put('ResizeObserver', NoResize);
  put('navigator', { language: locale, userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.7 Chrome/138.0.7204.97 Electron/37.2.0', platform: 'MacIntel' });

  const client = {
    fetchJson: async (path: string) => (path === '/v1/projects' ? { projects: [] } : path === '/v1/usage' ? { ok: true, rows: [] } : path.startsWith('/v1/sessions') ? { sessions: [] } : {}),
    fetchResponse: async () => new Response('{"decisions":[]}'),
    sessionStoreEventsUrl: () => '',
  };
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId: () => undefined, setConfig: () => undefined };
  const host = window.document.getElementById('root')!;
  const root = createRoot(host);

  try {
    _resetSessionsServiceSingletonForTest();
    await act(async () => {
      root.render(createElement(
        DaemonContext.Provider,
        { value: daemon as never },
        createElement(CellShell, {
          desktopSpaces: true,
          navigation: (mode: string) => createElement(ChatConversationList, { desktopMode: mode as never }),
          Terminal: () => createElement('div', null, 'pty'),
          children: createElement('div', null, 'chat'),
        }),
      ));
    });
    await act(async () => {
      window.dispatchEvent(new window.CustomEvent('elanous:cells-native', {
        detail: { browser: { open: false, poppedOut: false, driving: false, title: '' }, files: { open: false } },
      }));
    });
    await act(async () => { await getSessionsService(client as never).forceRefresh().catch(() => undefined); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return collectDomWords(host);
  } finally {
    await act(async () => { root.unmount(); });
    _resetSessionsServiceSingletonForTest();
    const g = globalThis as Record<string, unknown>;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete g[key];
    }
  }
}

/** Render the right-panel-strip.html in the given locale. */
export function renderPanelStripWords(locale: WorkScreenLocale): string[] {
  const html = readFileSync(join(DESKTOP_SRC, 'right-panel-strip.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  try {
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: locale });
    dom.window.eval(dom.window.document.querySelector('script')!.textContent!);
    const panel = (dom.window as unknown as { __elnPanel: { set(s: object): void } }).__elnPanel;
    panel.set({ browser: true, files: true, work: true, mode: 'tabs', active: 'work', splitEnabled: true, browserTurn: 'My turn', workMark: 'live' });
    return collectDomWords(dom.window.document.body);
  } finally {
    dom.window.close();
  }
}

/** Render browser-toolbar.html + browser-toolbar/*.js in the given locale. */
export function renderBrowserBarWords(locale: WorkScreenLocale): string[] {
  const html = readFileSync(join(DESKTOP_SRC, 'browser-toolbar.html'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://toolbar.invalid/' });
  try {
    Object.defineProperty(dom.window.navigator, 'language', { configurable: true, value: locale });
    if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => undefined;
    const scripts = TOOLBAR_SCRIPTS.map((name) => readFileSync(join(DESKTOP_SRC, 'browser-toolbar', name), 'utf8')).join('\n');
    dom.window.eval(scripts);
    const eln = (dom.window as unknown as { __eln: { set(s: object): void } }).__eln;
    eln.set({
      language: locale.startsWith('ko') ? 'ko' : 'en',
      url: 'https://example.com',
      canBack: true,
      canForward: true,
      space: 'human',
      tabs: [{ id: 1, title: 'Tab 1', active: true }, { id: 2, title: 'Tab 2', active: false }],
      saveOffer: { host: 'example.com' },
    });
    return collectDomWords(dom.window.document.body);
  } finally {
    dom.window.close();
  }
}

/** Render all three desktop work-screen surfaces in a given locale. */
export async function renderWorkScreenWords(locale: WorkScreenLocale): Promise<WorkScreenSurfaceWords> {
  const terminalScreen = await renderTerminalScreenWords(locale);
  const panelStrip = renderPanelStripWords(locale);
  const browserBar = renderBrowserBarWords(locale);
  return { terminalScreen, panelStrip, browserBar };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-SCREEN-SPEAKS-KOREAN',
  title: 'The terminal screen, the side panel and the browser bar have no English words in the Korean app',
  async run(ctx) {
    const ko = await renderWorkScreenWords('ko-KR');
    const en = await renderWorkScreenWords('en-US');
    const report = reportListedEnglishInKorean(ko);
    ctx.recorder.event('work-screen.languages', {
      koCounts: { terminalScreen: ko.terminalScreen.length, panelStrip: ko.panelStrip.length, browserBar: ko.browserBar.length },
      enCounts: { terminalScreen: en.terminalScreen.length, panelStrip: en.panelStrip.length, browserBar: en.browserBar.length },
      englishInKorean: report,
    });

    const totalEnglish = report.terminalScreen.length + report.panelStrip.length + report.browserBar.length;
    if (totalEnglish > 0) {
      const detail = [
        report.terminalScreen.length ? `terminalScreen=[${report.terminalScreen.join(', ')}]` : '',
        report.panelStrip.length ? `panelStrip=[${report.panelStrip.join(', ')}]` : '',
        report.browserBar.length ? `browserBar=[${report.browserBar.join(', ')}]` : '',
      ].filter(Boolean).join(' ; ');
      return simWorldFailure(`English words found in Korean mode: ${detail}`, 'english-words-in-korean-mode');
    }
    return { ok: true };
  },
}];
