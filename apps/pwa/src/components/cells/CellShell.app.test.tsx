// DESKTOP-APPS-FIND-RUN — the real chat-page cell host (CellShell) takes the Apps screen's open request and shows the app in
// a sandboxed frame with only the devices the person allowed; a second request for the same app reuses its cell.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { parseHTML } from 'linkedom';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import type { DaemonClient } from '@/lib/daemon-client';
import { cellLayoutPolicy, defaultCellState, openCell, requestOpenApp, saveCellState } from '@/lib/cell-layout';
import { FOCUS_CELL_EVENT, NEW_CHAT_EVENT, REQUEST_TERMINALS_EVENT } from '@/lib/desktop-space';
import { CENTER_TERMINAL_EVENT } from '@/lib/center-terminal-split';
import { CellShell } from './CellShell';

const originals = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, Node: globalThis.Node, Event: globalThis.Event,
  CustomEvent: globalThis.CustomEvent, navigator: globalThis.navigator, ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, act: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT };
let root: import('react-dom/client').Root;
let host: HTMLElement;
const memory = new Map<string, string>();
const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };

beforeEach(async () => {
  memory.clear();
  const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  Object.assign(window, { localStorage: storage, innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  class NoResize { observe() {} disconnect() {} }
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, ResizeObserver: NoResize });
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

async function mount(desktopSpaces = false, door: { fetchJson: (path: string) => Promise<unknown> } = { fetchJson: async () => ({}) }) {
  const client = door as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: () => {} };
  await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon },
    createElement(CellShell, { desktopSpaces, navigation: (mode) => createElement('span', null, mode), Terminal: () => null, children: createElement('p', null, 'chat') }))));
}

test('the chat page opens the requested app in a sandboxed cell: camera on, microphone off, its own origin', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--kd.elanous.app/', allow: ['camera'] });
  await mount(true);
  const frames = host.querySelectorAll('iframe[data-elanous-app-cell="photo-booth"]');
  expect(frames.length).toBe(1);
  const frame = frames[0]!;
  expect([frame.getAttribute('src'), frame.getAttribute('allow'), frame.getAttribute('sandbox')?.split(' ').includes('allow-same-origin')])
    .toEqual(['https://photo-booth--kd.elanous.app/', "camera; microphone 'none'", true]);
  expect(frame.getAttribute('name')).toBe('elanous-app:photo-booth');
  expect(frame.getAttribute('sandbox')?.split(' ').some((f) => f.startsWith('allow-top-navigation') || f === 'allow-popups-to-escape-sandbox')).toBe(false);
  expect(host.querySelector('[data-desktop-space="chat"]')).not.toBeNull();
  expect(host.textContent).toContain('chat');
});

test('in a browser tab (no desktop frame guard) the app is never framed: it opens in its own tab (top level · its camera works)', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Chrome/131' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--kd.elanous.app/', allow: ['camera'] });
  await mount();
  expect(host.querySelector('iframe[data-elanous-app-cell]')).toBeNull();
  const link = host.querySelector('[data-elanous-app-outside] a');
  expect([link?.getAttribute('href'), link?.getAttribute('target'), link?.getAttribute('rel')]).toEqual(['https://photo-booth--kd.elanous.app/', '_blank', 'noopener noreferrer']);
});

test('a browser shell with the app frame guard embeds a hosted app with consented camera', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Chrome/131' } });
  Object.assign(window, { isSecureContext: true });
  const guard = document.createElement('meta');
  guard.name = 'elanous-app-frame-guard';
  document.head.append(guard);
  requestOpenApp(storage, cellLayoutPolicy(), null, {
    id: 'photo-booth', name: 'Photo Booth', entry: 'https://photo-booth--alice.elanous.app/', allow: ['camera'],
  });

  await mount();

  const frame = host.querySelector('iframe[data-elanous-app-cell="photo-booth"]');
  expect(frame?.getAttribute('src')).toBe('https://photo-booth--alice.elanous.app/');
  expect(frame?.getAttribute('allow')).toBe("camera; microphone 'none'");
  const sandbox = frame?.getAttribute('sandbox')?.split(' ');
  expect(sandbox).toContain('allow-same-origin');
  expect(sandbox).not.toContain('allow-top-navigation');
});

test('an app on the page origin runs without allow-same-origin', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  requestOpenApp(storage, cellLayoutPolicy(), null, { id: 'inside', name: 'Inside', entry: 'https://app.elanous.local/x/', allow: [] });
  await mount();
  const frame = host.querySelector('iframe[data-elanous-app-cell="inside"]');
  expect([frame?.getAttribute('allow'), frame?.getAttribute('sandbox')?.split(' ').includes('allow-same-origin')]).toEqual(["camera 'none'; microphone 'none'", false]);
});

test('desktop spaces retain the chat and the same session across button, menu and widget actions', async () => {
  const policy = cellLayoutPolicy();
  const chat = defaultCellState(policy, () => 'chat-main');
  const first = openCell(chat, { id: 'first-cell', kind: 'terminal', terminalId: 'split-first', launcher: 'shell' }, policy);
  const second = openCell(first, { id: 'second-cell', kind: 'terminal', terminalId: 'split-second', launcher: 'shell' }, policy);
  saveCellState(storage, policy, null, second);
  await mount(true);

  const chatBody = host.querySelector('p');
  const activeSpace = () => host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
  const sessions = () => Array.from(host.querySelectorAll('[data-cell-kind="terminal"]'), (cell) => cell.getAttribute('data-cell-session'));
  expect(activeSpace()).toBe('chat');
  expect(sessions()).toEqual([]);
  expect(host.querySelector('[data-desktop-list="conversations"]')).not.toBeNull();

  await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === 'Terminal')!.click(); });
  expect(activeSpace()).toBe('terminal');
  expect(sessions()).toEqual(['split-first', 'split-second']);

  await act(async () => { window.dispatchEvent(new CustomEvent(CENTER_TERMINAL_EVENT, { detail: { action: 'toggle' } })); });
  expect(activeSpace()).toBe('chat');
  expect(sessions()).toEqual([]);
  expect(host.querySelector('p')).toBe(chatBody);

  await act(async () => { window.dispatchEvent(new CustomEvent(FOCUS_CELL_EVENT, { detail: { sessionId: 'split-first' } })); });
  expect(activeSpace()).toBe('terminal');
  expect(sessions()).toEqual(['split-first', 'split-second']);
  expect(host.querySelector('[data-cell-focused="true"]')?.getAttribute('data-cell-session')).toBe('split-first');
});

test('structured terminal requests move the mounted conversation and Back to chat keeps it', async () => {
  await mount(true);
  const conversation = host.querySelector('[data-conversation-id="conversation-1"]');
  await act(async () => {
    window.dispatchEvent(new CustomEvent(REQUEST_TERMINALS_EVENT, { detail: { count: 3 } }));
  });
  expect(host.querySelector('[data-chat-placement="right-top"]')).toBe(conversation);
  expect(host.querySelector('[data-desktop-list="session-tree"]')).not.toBeNull();
  expect(host.querySelectorAll('[data-cell-kind="terminal"]')).toHaveLength(3);
  expect(host.querySelector('[role="status"]')?.textContent).toContain('because you asked for 3 terminals');
  await act(async () => {
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Back to chat')!.click();
  });
  expect(host.querySelector('[data-chat-placement="center"]')).toBe(conversation);
  await act(async () => {
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Split')!.click();
  });
  expect(host.querySelector('[role="status"]')?.textContent).toContain('because you split');
  await act(async () => { window.dispatchEvent(new Event(NEW_CHAT_EVENT)); });
  expect(host.querySelector('[data-chat-placement="center"]')).toBe(conversation);
});

test('shell notifications leave Chat selected and both Mac split shortcuts switch modes', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Electron', platform: 'MacIntel' } });
  await mount(true);
  const mode = () => host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space');
  await act(async () => {
    window.dispatchEvent(new CustomEvent('elanous:terminal-panes-changed', { detail: { projectId: null } }));
    window.dispatchEvent(new CustomEvent(REQUEST_TERMINALS_EVENT, { detail: { count: 0 } }));
  });
  expect(mode()).toBe('chat');
  const key = (key: string, modifiers: Partial<KeyboardEvent>) => {
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key, ...modifiers }));
  };
  await act(async () => { key('d', { metaKey: true }); });
  expect(mode()).toBe('terminal');
  await act(async () => { key('`', { ctrlKey: true }); });
  expect(mode()).toBe('chat');
  await act(async () => { key('D', { metaKey: true, shiftKey: true }); });
  expect(mode()).toBe('terminal');
});

test('the web page (no desktop shell) goes from the first render through its loaded layout to a later render', async () => {
  // Before the layout is read the shell returns early; a hook after that return changes the hook count and React throws.
  const errors: unknown[] = [];
  const error = console.error;
  console.error = (...args: unknown[]) => { errors.push(args[0]); };
  try {
    await mount(false);
    expect(host.querySelector('[data-cells]')).not.toBeNull();
    expect(host.textContent).toContain('chat');
    await mount(false);
    expect(host.textContent).toContain('chat');
  } finally { console.error = error; }
  expect(errors.map(String).filter((line) => /hook/i.test(line))).toEqual([]);
});

/** The names and texts a person meets on the real terminal page with a terminal cell open. */
async function terminalPage(language: string): Promise<{ text: string; names: string[] }> {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1', language } });
  const policy = cellLayoutPolicy();
  let n = 0;
  saveCellState(storage, null, defaultCellState(policy, (kind) => `${kind}-${++n}`));
  await mount(true);
  await act(async () => { window.dispatchEvent(new CustomEvent(REQUEST_TERMINALS_EVENT)); });
  const terminal = [...host.querySelectorAll('button')].find((b) => ['Terminal', '터미널'].includes(b.textContent ?? ''));
  await act(async () => { terminal!.click(); });
  const names = [...host.querySelectorAll('[aria-label],[title]')].flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title')]).filter((n): n is string => !!n);
  return { text: host.textContent ?? '', names };
}

test('the terminal page of a Korean app is Korean', async () => {
  const ko = await terminalPage('ko-KR');
  expect(ko.names).toContain('새 터미널 칸');
  expect(ko.text).toContain('터미널 칸을 열면 여기서 지휘할 수 있습니다.');
  expect(ko.names).toContain('새 터미널 칸 (Alt+Shift+T)');
  // «terminal» and «chat» are this test's own page parts; Ctrl, Alt and Shift are keys
  expect([...ko.names, ko.text.replace(/terminal|chat/g, '')].flatMap((name) => name.match(/[A-Za-z]{2,}/g) ?? []).filter((word) => !['Ctrl', 'Alt', 'Shift'].includes(word))).toEqual([]);
});

test('an English app keeps its words', async () => {
  const en = await terminalPage('en-US');
  expect(en.names).toContain('New terminal cell');
  expect(en.text).toContain('Open a terminal cell to conduct it from here.');
  // the canvas's own name comes from the workflow word file
  expect(en.names.filter((name) => /[가-힣]/.test(name.replace('위브', '')))).toEqual([]);
});

test('terminals opened with «+» stand side by side at full height, and a click on one moves none of them', async () => {
  // 내부 문서 `SIMPLE-VIEW` — a kept layout of three plain terminals, as an earlier version left it.
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  const policy = cellLayoutPolicy();
  let kept = defaultCellState(policy, () => 'chat-main');
  for (const id of ['one', 'two', 'three']) kept = openCell(kept, { id: `${id}-cell`, kind: 'terminal', terminalId: `split-${id}`, launcher: 'shell' }, policy);
  saveCellState(storage, policy, null, kept);
  const size = { clientWidth: 1200, clientHeight: 700 };
  for (const [name, value] of Object.entries(size)) Object.defineProperty(window.HTMLElement.prototype, name, { configurable: true, get: () => value });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 700, width: 1200, height: 700 }) as DOMRect;
  await mount(true);
  await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === 'Terminal')!.click(); });
  const cells = () => [...host.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
  const places = () => cells().map((cell) => [cell.dataset.cellSession ?? cell.getAttribute('data-cell-session'), cell.style.left, cell.style.top, cell.style.width, cell.style.height].join(' ')).sort();
  expect(cells().map((cell) => cell.getAttribute('data-cell-role'))).toEqual(['focus', 'focus', 'focus']);
  const before = places();
  for (const cell of cells()) {
    await act(async () => { cell.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(places()).toEqual(before);
  }
  expect(host.querySelectorAll('[data-cell-kind="terminal"] button[aria-label="Close cell"]')).toHaveLength(3);
  expect(host.querySelectorAll('[data-cell-kind="terminal"] button[aria-label="Split right"]')).toHaveLength(3);
});

test('the new-pane list offers the other computers, and one press opens els there and is remembered', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  const policy = cellLayoutPolicy();
  saveCellState(storage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'one-cell', kind: 'terminal', terminalId: 'split-one', launcher: null }, policy));
  const { terminalLaunchers, unknownLauncherStatuses, LAST_LAUNCHER_KEY, RECENT_SSH_KEY } = await import('@/lib/terminal-pane-tree');
  const answer = { launchers: unknownLauncherStatuses(terminalLaunchers()), sshHosts: [{ name: 'mini', source: 'config', online: null }, { name: 'studio', source: 'config', online: true }] };
  await mount(true, { fetchJson: async (path: string) => (path.includes('terminal-launchers') ? answer : {}) });
  await act(async () => { [...host.querySelectorAll('button')].find((button) => button.textContent === 'Terminal')!.click(); });
  expect([...host.querySelectorAll('[data-ssh-host]')].map((row) => row.getAttribute('data-ssh-host'))).toEqual(['mini', 'studio']);
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="els:studio"]')!.click(); });
  expect(host.querySelector('[data-terminal-picker]')).toBeNull();
  expect(host.querySelector('[data-cell-session="split-one"]')?.getAttribute('aria-label')).toContain('studio · els');
  expect([memory.get(LAST_LAUNCHER_KEY), memory.get(RECENT_SSH_KEY)]).toEqual(['els:studio', '["els:studio"]']);
  // kept with the pane: the next start of the app opens els there again
  expect([...memory.values()].some((value) => value.includes('"launcher":"els:studio"'))).toBe(true);
});
