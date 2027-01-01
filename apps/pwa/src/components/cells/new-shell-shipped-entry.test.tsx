import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { cellLayoutPolicy, defaultCellState, openCell, saveCellState } from '@/lib/cell-layout';

const original = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event, CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, fetch: globalThis.fetch, ResizeObserver: globalThis.ResizeObserver, IS_REACT_ACT_ENVIRONMENT: (globalThis as any).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
let active: Element | null;
let commands: string[];
let output: ((frame: unknown) => void) | undefined;
let input: string;
let terminalId: string;

beforeEach(async () => {
  commands = []; input = ''; terminalId = ''; output = undefined;
  const { window } = parseHTML('<!doctype html><html><head></head><body><div id="root"></div></body></html>');
  const memory = new Map<string, string>();
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
  Object.assign(window, { localStorage: storage, sessionStorage: storage, innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 });
  Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 });
  active = window.document.body;
  Object.defineProperty(window.document, 'activeElement', { configurable: true, get: () => active?.isConnected ? active : window.document.body });
  window.HTMLElement.prototype.focus = function () { active = this as unknown as Element; };
  class NoResize { observe() {} unobserve() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize, navigator: { userAgent: 'Electron Windows', platform: 'Win32' }, fetch: async () => new Response(readFileSync(new URL('../../../public/libghostty/ghostty-vt.wasm', import.meta.url))) });
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.getElementById('root')!;
  const { createRoot } = await import('react-dom/client');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); Object.assign(globalThis, original); });

function emit(data: string) {
  const payload = JSON.stringify({ terminalId, data });
  output?.({ params: { sessionId: 'conversation-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: `[elanous/term/terminalOutput] ${terminalId}\n${payload}\n<<elanous-term-end ${terminalId}>>` } } } });
}
async function mount(auto = false) {
  // Next's ssr:false dynamic loader checks for a browser at import time.
  const { CellShell } = await import('./CellShell');
  if (auto) {
    const policy = cellLayoutPolicy();
    saveCellState(window.localStorage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'auto', kind: 'terminal', terminalId: 'auto-term', launcher: 'shell' }, policy));
  }
  const shell = { id: 'shell', label: 'Shell', command: '', key: 's', installed: true, signedIn: null, install: '' };
  const acp = {
    ready: Promise.resolve('conversation-1'),
    onState: () => () => {},
    on: (_: string, cb: typeof output) => { output = cb; return () => { output = undefined; }; },
    send: async (method: string, params: any) => {
      if (method === 'terminal/spawn') { terminalId = params.terminalId; return { status: 'attached', snapshot: 'ready' }; }
      if (method === 'terminal/input') {
        input += params.data;
        if (input.includes('\r')) {
          const line = input.split('\r')[0]!; input = '';
          commands.push(line);
          const proc = Bun.spawn(['/bin/sh', '-c', line], { stdout: 'pipe', stderr: 'pipe' });
          const result = await new Response(proc.stdout).text();
          await proc.exited;
          emit(result.replaceAll('\n', '\r\n'));
        }
      }
      return {};
    }, close: () => {},
  };
  const daemon = { client: { fetchJson: async () => ({ launchers: [shell] }), connectAcp: () => acp }, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(CellShell, null, createElement('input', { 'data-chat': '' })))); });
}
async function waitFor(check: () => boolean) {
  for (let n = 0; n < 150 && !check(); n++) await act(async () => { await Bun.sleep(20); });
  expect(check()).toBe(true);
}
test('Windows: picked Shell receives a command without another click', async () => {
  await mount();
  await act(async () => (host.querySelector('button[aria-label="New terminal cell"]') as HTMLButtonElement).click());
  await act(async () => (host.querySelector('[data-terminal-launcher-option="shell"]') as HTMLButtonElement).click());
  await waitFor(() => !!host.querySelector('textarea[aria-label="Terminal input"]') && !!terminalId);
  const terminal = host.querySelector('textarea[aria-label="Terminal input"]') as HTMLTextAreaElement;
  expect(document.activeElement).toBe(terminal);
  // Browser input events are the outside keyboard; the app reads the textarea and sends the bytes.
  await act(async () => { terminal.value = 'echo scene_focus_ok'; terminal.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await act(async () => { const enter = new window.Event('input', { bubbles: true }); Object.defineProperty(enter, 'inputType', { value: 'insertLineBreak' }); terminal.dispatchEvent(enter); });
  await waitFor(() => commands.length > 0);
  expect(commands).toEqual(['echo scene_focus_ok']);
  let screen: any = terminal;
  while (screen && !screen.__elanousTerm) screen = screen.parentElement;
  expect(screen?.__elanousTerm).toBeDefined();
  await screen.__elanousTerm.whenReady();
  await waitFor(() => JSON.stringify(screen?.__elanousTerm?.snapshot()).includes('scene_focus_ok'));
});
test('Windows: an automatically opened terminal leaves chat focused', async () => {
  const chat = document.createElement('input'); document.body.appendChild(chat); chat.focus();
  let typed = 0;
  chat.addEventListener('input', () => { typed++; });
  await mount(true);
  await waitFor(() => !!host.querySelector('textarea[aria-label="Terminal input"]'));
  expect(document.activeElement).toBe(chat);
  await act(async () => { document.activeElement!.dispatchEvent(new window.Event('input', { bubbles: true })); });
  expect(typed).toBe(1);
});
