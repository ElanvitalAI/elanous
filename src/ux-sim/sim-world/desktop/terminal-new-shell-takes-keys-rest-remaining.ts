import { checkServerShells } from './TERMINALS-SPLIT-SIMPLY.js';
// Real CellShell, Ghostty and ACP/PreviewTerminal; JSDOM simulates Windows, not the Windows app.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createReactHookHarness } from '../../../../apps/pwa/src/lib/testing/react-hook-harness.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { desktopButton } from './overview-render.js';
import { createWsBridge } from '../../../boot/ws-bridge.js';
import { runAcpServer } from '../../../acp/server.js';
import type { AcpConnectionHandler } from '../../../acp/transport/index.js';
import { createSession } from '../../../session/index.js';
import { __resetPreviewTapRegistry, findPreviewTerminalsById } from '../../../web-terminal/preview-tap-registry.js';

// TERMINAL-NEW-SHELL-TAKES-KEYS-REST-REMAINING — exercise the real TerminalPanel entry point.

const require = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

type BrowserWindow = {
  location: { search: string; pathname: string };
  innerWidth: number;
  localStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
  addEventListener(type: string, listener: (...args: unknown[]) => void): void;
  removeEventListener(type: string, listener: (...args: unknown[]) => void): void;
  dispatchEvent(event: unknown): boolean;
  prompt(): string | null;
  matchMedia(query: string): { matches: boolean; addEventListener(): void; removeEventListener(): void };
};

const panelScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-NEW-SHELL-TAKES-KEYS-REST-REMAINING',
  title: 'A newly selected shell receives keyboard focus when its cell opens',
  async run(ctx) {
    // SimKit contract observation only; C1 below is asserted from the executed component tree.
    ctx.readProduct?.('apps/pwa/src/components/terminal/TerminalPanel.tsx');
    ctx.readProduct?.('apps/pwa/src/components/terminal/TerminalView.tsx');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const previousAnimationFrame = globalThis.requestAnimationFrame;
    const storage = new Map<string, string>();
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const fakeWindow: BrowserWindow = {
      location: { search: '', pathname: '/' },
      innerWidth: 1280,
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => { storage.set(key, value); },
        removeItem: (key) => { storage.delete(key); },
      },
      addEventListener: (type, listener) => { const set = listeners.get(type) ?? new Set(); set.add(listener); listeners.set(type, set); },
      removeEventListener: (type, listener) => { listeners.get(type)?.delete(listener); },
      dispatchEvent: () => true,
      prompt: () => null,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: fakeWindow });
    (globalThis as { requestAnimationFrame?: (callback: FrameRequestCallback) => number }).requestAnimationFrame = (callback) => { callback(0); return 0; };

    const daemon = {
      client: {
        voiceWsUrl: () => '',
        connectAcp: () => ({ send: async () => ({}) }),
        listTerminals: async () => ({ terminals: [], scope: undefined }),
        listProgressFrames: async () => ({ logs: [] }),
        fetchTerminalLineage: async (id: string) => ({ key: id, rows: [] }),
        fetchTerminalScrollback: async (id: string) => ({ id, lines: 0, totalLines: 0, scrollback: '' }),
        fetchTerminalFrame: async (id: string) => ({ id, frame: '', frameAt: 0, frameSource: 'stored' }),
        renameTerminal: async () => ({ status: 'success' }),
      },
      config: { baseUrl: '', token: '' },
      sessionId: 'sim-session',
    };
    const harness = createReactHookHarness(require('react'));
    try {
      const panel = await import('../../../../apps/pwa/src/components/terminal/TerminalPanel.js');
      harness.provide(DaemonContext, daemon);
      harness.render(() => panel.TerminalPanel());
      await harness.settle();

      const tabs = harness.find((element) => typeof element.props.onActiveChange === 'function');
      const before = harness.find((element) => element.type === panel.TerminalPaneLayout).props;
      (tabs.props.onActiveChange as (id: string) => void)('new-cell');
      await harness.settle();
      const after = harness.find((element) => element.type === panel.TerminalPaneLayout).props;
      const focusTurn = after.focusTurn as number;
      const activeId = after.activeId as string | null;
      const selectedShellOpened = activeId === 'new-cell' && focusTurn === ((before.focusTurn as number) + 1);
      const c1 = selectedShellOpened;
      const e1 = typeof after.focusTurn === 'number' && typeof after.onForeignInputActivity === 'function';
      ctx.recorder.event('C1.selected-shell-focus', { focusTurn, activeId, c1 });
      ctx.recorder.event('E1.previous-piece-pinned', { layoutFocusTurn: after.focusTurn, hasInputActivityCallback: e1 });
      ctx.recorder.event('simkit.metric', { focusTurn, selectionObserved: c1 ? 1 : 0, previousPieceGreen: e1 ? 1 : 0 });

      const evidencePath = join(ctx.universeRoot, 'terminal-new-shell-takes-keys-rest-remaining.json');
      writeFileSync(evidencePath, JSON.stringify({ entry: 'TerminalPanel', selectedShell: activeId, focusTurn }));
      if (!c1) return simWorldFailure(`production TerminalPanel did not advance the selected shell focus turn: ${JSON.stringify({ before: before.focusTurn, after: focusTurn, activeId })}`, 'selected shell focus turn failed');
      if (!e1) return simWorldFailure('TerminalPaneLayout did not receive the existing focus contract', 'previous terminal focus piece regressed');
      return { ok: true };
    } finally {
      harness.unmount();
      if (previousWindow === undefined) Reflect.deleteProperty(globalThis, 'window');
      else Object.defineProperty(globalThis, 'window', previousWindow);
      if (previousAnimationFrame === undefined) delete (globalThis as { requestAnimationFrame?: typeof requestAnimationFrame }).requestAnimationFrame;
      else globalThis.requestAnimationFrame = previousAnimationFrame;
    }
  },
}];

// Real CellShell, Ghostty and ACP/PreviewTerminal; JSDOM simulates Windows, not the Windows app.

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
type Term = { whenReady(): Promise<void>; buffer: { active: { length: number; getLine(y: number): { translateToString(trim?: boolean): string } | undefined } } };

const shellScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-NEW-SHELL-TAKES-KEYS-REST-REMAINING',
  title: 'A selected shell takes the keyboard and runs a command',
  async run(ctx) {
    const splitResult = await checkServerShells(ctx);
    if (!splitResult.ok) return splitResult;
    const deviceDir = join(ctx.universeRoot, `keyboard-${ctx.seed}`);
    await mkdir(deviceDir, { recursive: true });
    const wasm = readFileSync(new URL('../../../../apps/pwa/public/libghostty/ghostty-vt.wasm', import.meta.url));
    const sessionId = createSession().id;
    const stop = new AbortController();
    const { promise: accepted, resolve: accept } = Promise.withResolvers<AcpConnectionHandler>();
    const acpDone = runAcpServer({
      extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal, hasSession: (id) => id === sessionId,
      transportFactory: async (handler) => { accept(handler); return { kind: 'in-process', address: `keys-${ctx.seed}://`, close: async () => {} }; },
    });
    const bridge = createWsBridge({ acpOnConnection: await accepted, hostname: '127.0.0.1', port: 0, trace: () => {} });
    const server = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/v1/acp') return bridge.tryUpgrade(req, srv as never) ?? new Response('upgrade failed', { status: 400 });
        if (url.pathname === '/v1/desktop/terminal-launchers') return Response.json({ launchers: [{ id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' }] });
        if (url.pathname === '/v1/projects') return Response.json({ projects: [{ id: 'default', primaryFolder: deviceDir }] });
        if (url.pathname.endsWith('/ghostty-vt.wasm')) return new Response(wasm, { headers: { 'content-type': 'application/wasm' } });
        return Response.json({ items: [], decisions: [], messages: [], projects: [], organs: [], panes: [] });
      }, websocket: bridge.websocket as never,
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: `${baseUrl}/app/chat/`, pretendToBeVisual: true });
    Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'Win32' });
    Object.defineProperty(dom.window.navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, writable: true, value }); };
    const originalFetch = globalThis.fetch;
    install('window', dom.window); install('document', dom.window.document); install('navigator', dom.window.navigator);
    install('IS_REACT_ACT_ENVIRONMENT', true);
    install('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16));
    install('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id));
    install('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (raw.includes('ghostty-vt.wasm')) return new Response(wasm, { headers: { 'content-type': 'application/wasm' } });
      return originalFetch(raw.startsWith('/') ? `${baseUrl}${raw}` : input, init);
    });
    dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1201 });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 801 });
    Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 });
    dom.window.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    if (!dom.window.HTMLElement.prototype.scrollTo) dom.window.HTMLElement.prototype.scrollTo = function () {};
    const React = requirePwa('react') as { createElement: (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => unknown; act: (fn: () => Promise<void> | void) => Promise<void> };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot: (el: Element) => { render: (node: unknown) => void; unmount: () => void } };
    const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider.js');
    const { DaemonClient } = await import('../../../../apps/pwa/src/lib/daemon-client.js');
    const { CellShell } = await import('../../../../apps/pwa/src/components/cells/CellShell.js');
    const { XtermView } = await import('../../../../apps/pwa/src/components/terminal/TerminalView.js');
    const client = new DaemonClient({ baseUrl, token: '', provider: 'anthropic' });
    const root = createRoot(dom.window.document.getElementById('root')!);
    const act = async (fn: () => Promise<void> | void) => { await React.act(async () => { await fn(); }); };
    const settle = async () => { for (let i = 0; i < 3; i++) await act(() => wait(10)); };
    try {
      const RealTerminal = (props: Record<string, unknown>) => React.createElement(XtermView, { ...props, mode: 'own' });
      await act(() => root.render(React.createElement(DaemonContext.Provider, { value: { client, config: { baseUrl, token: '', provider: 'anthropic' }, setConfig: () => {}, sessionId, setSessionId: () => {} } as never }, React.createElement(CellShell, { desktopSpaces: true, navigation: () => 'Sessions', Terminal: RealTerminal }, 'Conversation'))));
      await settle();
      const click = async (label: string) => { const button = desktopButton(dom.window.document as never, label); if (!button) throw new Error(`Missing button ${label}`); await act(() => button.click()); await settle(); };
      await click('Terminal');
      const area = dom.window.document.querySelector<HTMLElement>('[data-cells]');
      if (!area) return simWorldFailure('missing cell area');
      Object.defineProperty(area, 'clientWidth', { configurable: true, value: 1201 });
      Object.defineProperty(area, 'clientHeight', { configurable: true, value: 801 });
      await act(() => { dom.window.dispatchEvent(new dom.window.Event('resize')); });
      await settle();
      await click('Split right');
      const shell = dom.window.document.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="shell"]');
      if (!shell) return simWorldFailure('shell picker missing');
      await act(() => shell.click());
      const deadline = Date.now() + 12000;
      let host: (HTMLElement & { __elanousTerm?: Term }) | null = null;
      let input: HTMLTextAreaElement | null = null;
      while (Date.now() < deadline) {
        await act(() => wait(50));
        host = dom.window.document.querySelector('[data-cell-kind="terminal"] [data-xterm-host]');
        input = host?.querySelector('textarea') ?? null;
        if (host?.__elanousTerm && input && dom.window.document.activeElement === input) break;
      }
      if (!host?.__elanousTerm || !input || dom.window.document.activeElement !== input) return simWorldFailure(`selected shell did not take keyboard: ${dom.window.document.activeElement?.outerHTML.slice(0, 300)}`);
      const term = host.__elanousTerm;
      await term.whenReady();
      await act(() => {
        input!.value = "printf '%s%s\\n' FOCUS _WORKS";
        input!.dispatchEvent(new dom.window.InputEvent('input', { inputType: 'insertText', bubbles: true }));
        input!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      });
      let text = '';
      const until = Date.now() + 10000;
      while (Date.now() < until) {
        await act(() => wait(50));
        text = Array.from({ length: term.buffer.active.length }, (_, y) => term.buffer.active.getLine(y)?.translateToString(true) ?? '').join('\n');
        if (text.includes('FOCUS_WORKS')) break;
      }
      const terminalId = host.closest<HTMLElement>('[data-cell-kind="terminal"]')?.dataset.cellSession ?? '';
      const live = findPreviewTerminalsById(terminalId).filter(({ pt }) => pt.isAlive).length;
      const focused = dom.window.document.activeElement === input;
      ctx.recorder.event('desktop.new-shell.keyboard', { focused, terminalId, live, output: text.slice(-500), windowsSimulation: true });
      if (!focused || !text.includes('FOCUS_WORKS') || live !== 1) return simWorldFailure(`command did not execute in focused selected shell: focused=${focused} live=${live} output=${JSON.stringify(text.slice(-500))}`);
      return { ok: true };
    } finally {
      await act(() => root.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as unknown as Record<string, unknown>)[key]; }
      dom.window.close();
      await server.stop(true); stop.abort(); await acpDone.catch(() => {}); __resetPreviewTapRegistry();
    }
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-NEW-SHELL-TAKES-KEYS-REST-REMAINING',
  title: 'A selected shell takes keyboard focus and runs a command',
  async run(ctx) {
    const panel = await panelScenarios[0]!.run(ctx);
    if (!panel.ok) return panel;
    return shellScenarios[0]!.run(ctx);
  },
}];
