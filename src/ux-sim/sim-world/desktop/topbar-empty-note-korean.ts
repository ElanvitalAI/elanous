// ELAN-ASK-RUN-47D18494-970B-45D5-9D12-0C2F877891E0-4 — TopBar menu controls and desktop-modes empty note speak Korean while English stays unchanged
// Real: TopBar + ConductorBar + conductorPolicy (reading graphs/policies/desktop-modes.yaml) + screen-words.
// Fake: linkedom window, navigator.language, localStorage, DaemonContext.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { ConductorBar } from '../../../../apps/pwa/src/components/cells/ConductorBar';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { ThemeProvider } from '../../../../apps/pwa/src/components/providers/ThemeProvider';
import { TopBar } from '../../../../apps/pwa/src/components/shell/TopBar';
import { conductorPolicy } from '../../../../apps/pwa/src/lib/conductor-view';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwa('react');
const { createRoot } = pwa('react-dom/client');

type Locale = 'ko-KR' | 'en-US';

interface RenderedControls {
  readonly menuButton: { ariaLabel: string | null; title: string | null; text: string };
  readonly closeButton: { ariaLabel: string | null; title: string | null; text: string };
  readonly emptyNote: string;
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

async function renderControls(locale: Locale): Promise<RenderedControls> {
  const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const localStorage = mapStorage();
  const sessionStorage = mapStorage();
  Object.assign(window, {
    localStorage,
    sessionStorage,
    innerWidth: 1440,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    location: { search: '?mode=terminal', href: 'http://localhost/app/chat/?mode=terminal', origin: 'http://localhost', pathname: '/app/chat/' },
    setTimeout,
    clearTimeout,
  });

  put('IS_REACT_ACT_ENVIRONMENT', true);
  put('window', window);
  put('document', window.document);
  put('HTMLElement', window.HTMLElement);
  put('Node', window.Node);
  put('Event', window.Event);
  put('CustomEvent', window.CustomEvent);
  put('localStorage', localStorage);
  put('sessionStorage', sessionStorage);
  put('navigator', { language: locale, userAgent: 'Mozilla/5.0 (Macintosh) @elanous/desktop/0.4.7 Chrome/138.0.7204.97 Electron/37.2.0', platform: 'MacIntel' });

  const client = {
    fetchJson: async () => ({}),
    fetchResponse: async () => new Response('{}'),
    sessionStoreEventsUrl: () => '',
  };
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId: () => undefined, setConfig: () => undefined };
  const wakeControl = { on: false, status: { supported: false, held: false, error: null }, toggle: () => undefined };
  const host = window.document.getElementById('root')!;
  const root = createRoot(host);

  const renderTree = (sidebarOpen: boolean) => createElement(
    DaemonContext.Provider,
    { value: daemon as never },
    createElement(
      ThemeProvider,
      null,
      createElement(
        'div',
        null,
        createElement(TopBar, { onToggleSidebar: () => undefined, sidebarOpen, wakeControl }),
        createElement(ConductorBar, {
          view: 'conductor',
          context: { rows: [], more: 0 },
          emptyNote: conductorPolicy().emptyNote,
          write: async () => ({ state: 'sent' as const }),
          onFocus: () => undefined,
          onNote: () => undefined,
        }),
      ),
    ),
  );

  try {
    await act(async () => { root.render(renderTree(false)); });
    const menuBtn = host.querySelector('header button');
    const menuButton = {
      ariaLabel: menuBtn?.getAttribute('aria-label') ?? null,
      title: menuBtn?.getAttribute('title') ?? null,
      text: (menuBtn?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    };

    await act(async () => { root.render(renderTree(true)); });
    const closeBtn = host.querySelector('header button');
    const closeButton = {
      ariaLabel: closeBtn?.getAttribute('aria-label') ?? null,
      title: closeBtn?.getAttribute('title') ?? null,
      text: (closeBtn?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    };

    const emptyNote = (host.querySelector('[data-el="conductor-empty"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return { menuButton, closeButton, emptyNote };
  } finally {
    await act(async () => { root.unmount(); });
    const g = globalThis as Record<string, unknown>;
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete g[key];
    }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TOPBAR-EMPTY-NOTE-KOREAN',
    title: 'TopBar menu controls and desktop-modes empty note speak Korean while English stays unchanged',
    async run(ctx) {
      const ko = await renderControls('ko-KR');
      const en = await renderControls('en-US');

      assert.deepEqual(ko.menuButton, { ariaLabel: '메뉴 열기', title: '메뉴 열기', text: '메뉴' });
      assert.deepEqual(ko.closeButton, { ariaLabel: '메뉴 닫기', title: '메뉴 닫기', text: '닫기' });
      assert.equal(ko.emptyNote, '터미널 칸을 열면 여기서 지휘할 수 있습니다.');

      assert.deepEqual(en.menuButton, { ariaLabel: 'open menu', title: 'open menu', text: 'Menu' });
      assert.deepEqual(en.closeButton, { ariaLabel: 'close menu', title: 'close menu', text: 'Close' });
      assert.equal(en.emptyNote, 'Open a terminal cell to conduct it from here.');

      ctx.recorder.event('topbar-empty-note-korean', { ko, en });
      return { ok: true };
    },
  },
];
