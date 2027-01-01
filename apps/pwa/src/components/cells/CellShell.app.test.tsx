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
import { DESKTOP_VIEW_STORAGE_KEY } from '@/lib/desktop-view';
import { terminalLaunchers } from '@/lib/terminal-pane-tree';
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

async function mount(desktopSpaces = false, door: { fetchJson: (path: string) => Promise<unknown> } = { fetchJson: async () => ({}) }, choose: (id: string) => void = () => {}) {
  const client = door as unknown as DaemonClient;
  const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: 'conversation-1', setSessionId: choose };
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

  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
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
  storage.setItem(DESKTOP_VIEW_STORAGE_KEY, 'full'); // «Split» stands in the full view's top row; the simple view is the default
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

// 12-31, on a Windows PC: «+» over an open chat did nothing, and the next message went into the old chat.
test('«+» over an open chat starts a new chat on the road of [New chat]; over the terminals it opens a terminal', async () => {
  const chosen: string[] = [];
  let asked = 0;
  window.addEventListener(NEW_CHAT_EVENT, () => { asked += 1; });
  await mount(true, undefined, (id) => { chosen.push(id); });
  const plus = () => host.querySelector<HTMLButtonElement>('[data-el="desktop.view.new"]')!;
  await act(async () => { plus().click(); });
  expect([chosen.length, asked, chosen[0] !== 'conversation-1' && !!chosen[0]]).toEqual([1, 1, true]);
  expect(host.querySelector('[data-desktop-space]')?.getAttribute('data-desktop-space')).toBe('chat');
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  await act(async () => { plus().click(); });
  expect([chosen.length, asked]).toEqual([1, 1]);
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
  storage.setItem(DESKTOP_VIEW_STORAGE_KEY, 'full'); // the cell buttons at the bottom belong to the full view
  saveCellState(storage, null, defaultCellState(policy, (kind) => `${kind}-${++n}`));
  await mount(true);
  await act(async () => { window.dispatchEvent(new CustomEvent(REQUEST_TERMINALS_EVENT)); });
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  return { text: host.textContent ?? '', names: namesIn(host) };
}

const namesIn = (from: Element) => [...from.querySelectorAll('[aria-label],[title]')].flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title')]).filter((n): n is string => !!n);
/** The rows and the install lines of the terminals that can be opened. */
const OPTION = '[data-terminal-launcher-option]', INSTALL_LINE = '[data-terminal-install-hints] p';
/** The same in every language: the names of the products, their commands and their install commands. «Shell» is a word, not a product. */
const PRODUCTS = terminalLaunchers().launchers.filter((one) => one.command).flatMap((one) => [one.label, one.command, one.install, one.installWindows ?? ''])
  .filter(Boolean).sort((a, b) => b.length - a.length);

/** The English words of a page, in its texts and in its names. In the rows and install lines only PRODUCTS are left out; every other word of them counts. */
function englishWords(shown: Element): string[] {
  const page = shown.cloneNode(true) as Element;
  const plain = (text: string) => PRODUCTS.reduce((rest, product) => rest.replaceAll(product, ' '), text);
  for (const row of page.querySelectorAll(`${OPTION},${INSTALL_LINE}`)) for (const el of [row, ...row.querySelectorAll('*')]) {
    for (const name of ['aria-label', 'title']) { const said = el.getAttribute(name); if (said) el.setAttribute(name, plain(said)); }
    for (const node of el.childNodes) if (node.nodeType === 3) node.textContent = plain(node.textContent ?? '');
  }
  // «terminal» and «chat» are this test's own page parts; Ctrl, Alt and Shift are keys
  return [...namesIn(page), (page.textContent ?? '').replace(/terminal|chat/g, '')].flatMap((said) => said.match(/[A-Za-z]{2,}/g) ?? []).filter((word) => !['Ctrl', 'Alt', 'Shift'].includes(word));
}

test('the terminal page of a Korean app is Korean', async () => {
  const ko = await terminalPage('ko-KR');
  expect(ko.names).toContain('새 터미널 칸');
  expect(ko.text).toContain('터미널 칸을 열면 여기서 지휘할 수 있습니다.');
  expect(ko.names).toContain('새 터미널 칸 (Alt+Shift+T)');
  expect(englishWords(host)).toEqual([]);
  // The look goes into the rows and the install lines too: an English word put there is found, as a text and as a name.
  for (const place of [OPTION, INSTALL_LINE]) {
    const page = host.cloneNode(true) as Element, el = page.querySelector(place)!;
    el.setAttribute('title', `${el.getAttribute('title') ?? ''} Unspoken`);
    el.append(' Untranslated');
    expect(englishWords(page).sort()).toEqual(['Unspoken', 'Untranslated']);
  }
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
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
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
  // CEO 12-28 (C): no row stands above the terminals; its marks are in the headers of the top corner cells, once each.
  expect(host.querySelector('[role="group"][aria-label="Desktop mode"]')).toBeNull();
  const { setNotices } = await import('@/lib/notices');
  await act(async () => { setNotices({ known: true }); });
  const marks = ['desktop.view.new', 'desktop.view.sign-in', 'notices.bell', 'desktop.side.right.toggle'].map((name) => [...host.querySelectorAll(`[data-el="${name}"]`)].map((mark) => mark.closest('[data-cell-kind="terminal"]')?.getAttribute('data-cell-session')));
  const last = [...cells()].sort((a, b) => parseFloat(b.style.left) - parseFloat(a.style.left))[0]!.getAttribute('data-cell-session');
  expect(marks).toEqual([[last], [last], [last], [last]]);
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'chat' })); });
  expect(host.querySelector('[data-el="desktop.view.sign-in"]')?.nextElementSibling?.querySelector('[data-el="notices.bell"]')).not.toBeNull(); // beside the sign-in
  await act(async () => { setNotices({ known: false }); });
});

test('a split makes the place first and asks there what to open; the terminal beside it keeps running', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  const policy = cellLayoutPolicy();
  saveCellState(storage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'one-cell', kind: 'terminal', terminalId: 'split-one', launcher: 'shell' }, policy));
  for (const [name, value] of Object.entries({ clientWidth: 1200, clientHeight: 700 })) Object.defineProperty(window.HTMLElement.prototype, name, { configurable: true, get: () => value });
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 700, width: 1200, height: 700 }) as DOMRect;
  const { terminalLaunchers, unknownLauncherStatuses } = await import('@/lib/terminal-pane-tree');
  const launchers = unknownLauncherStatuses(terminalLaunchers()).map((one) => ({ ...one, installed: true }));
  await mount(true, { fetchJson: async (path: string) => (path.includes('terminal-launchers') ? { launchers } : {}), connectAcp: () => ({ send: async () => ({}) }) } as never);
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-cell-session="split-one"] button[aria-label="Split right"]')!.click(); });
  const cells = () => [...host.querySelectorAll<HTMLElement>('[data-cell-kind="terminal"]')];
  expect(cells()).toHaveLength(2);
  const place = cells().find((cell) => cell.getAttribute('data-cell-session') !== 'split-one')!;
  const where = [place.style.left, place.style.width];
  expect(place.querySelector('[data-terminal-picker]')).not.toBeNull();
  expect(cells().find((cell) => cell !== place)!.querySelector('[data-terminal-picker]')).toBeNull();
  await act(async () => { place.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="codex"]')!.click(); });
  expect(host.querySelector('[data-terminal-picker]')).toBeNull();
  const opened = cells().find((cell) => cell.getAttribute('data-cell-session') !== 'split-one')!;
  expect([opened.style.left, opened.style.width]).toEqual(where);
  expect(opened.getAttribute('aria-label')).toMatch(/codex/i);
});

test('the new-pane list offers the other computers, and one press opens els there and is remembered', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  const policy = cellLayoutPolicy();
  saveCellState(storage, policy, null, openCell(defaultCellState(policy, () => 'chat-main'), { id: 'one-cell', kind: 'terminal', terminalId: 'split-one', launcher: null }, policy));
  const { terminalLaunchers, unknownLauncherStatuses, LAST_LAUNCHER_KEY, RECENT_SSH_KEY } = await import('@/lib/terminal-pane-tree');
  const answer = { launchers: unknownLauncherStatuses(terminalLaunchers()), sshHosts: [{ name: 'mini', source: 'config', online: null }, { name: 'studio', source: 'config', online: true }] };
  await mount(true, { fetchJson: async (path: string) => (path.includes('terminal-launchers') ? answer : {}) });
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  expect([...host.querySelectorAll('[data-ssh-host]')].map((row) => row.getAttribute('data-ssh-host'))).toEqual(['mini', 'studio']);
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="els:studio"]')!.click(); });
  expect(host.querySelector('[data-terminal-picker]')).toBeNull();
  expect(host.querySelector('[data-cell-session="split-one"]')?.getAttribute('aria-label')).toContain('studio · els');
  expect([memory.get(LAST_LAUNCHER_KEY), memory.get(RECENT_SSH_KEY)]).toEqual(['els:studio', '["els:studio"]']);
  // kept with the pane: the next start of the app opens els there again
  expect([...memory.values()].some((value) => value.includes('"launcher":"els:studio"'))).toBe(true);
});

test('an empty Terminal shows the kinds of terminal in its middle, and one press opens that one', async () => {
  Object.assign(globalThis, { navigator: { userAgent: 'Mozilla/5.0 Electron/45.6.1' } });
  const { terminalLaunchers, unknownLauncherStatuses, LAST_LAUNCHER_KEY } = await import('@/lib/terminal-pane-tree');
  const launchers = unknownLauncherStatuses(terminalLaunchers()).map((one) => ({ ...one, installed: one.id !== 'grok' }));
  const answer = { launchers, sshHosts: [{ name: 'studio', source: 'config', online: true }] };
  const socket = { send: async () => ({}) };
  await mount(true, { fetchJson: async (path: string) => (path.includes('terminal-launchers') ? answer : {}), connectAcp: () => socket } as never);
  expect(host.querySelector('[data-terminal-picker]')).toBeNull(); // Chat stays as it was
  await act(async () => { window.dispatchEvent(new CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
  const picker = host.querySelector('[data-terminal-picker]')!;
  expect(picker.textContent).toContain('What would you like to open?');
  expect(host.textContent).not.toContain('Choose a session or open a terminal');
  expect([...picker.querySelectorAll('[data-terminal-launcher-option]')].map((row) => row.getAttribute('data-terminal-launcher-option'))).toEqual([...launchers.map((one) => one.id), 'els:studio', 'ssh:studio']);
  await act(async () => { picker.querySelector<HTMLButtonElement>('[data-terminal-launcher-option="els:studio"]')!.click(); });
  expect(host.querySelector('[data-terminal-picker]')).toBeNull();
  expect(host.querySelectorAll('[data-cell-kind="terminal"]')).toHaveLength(1);
  expect(host.querySelector('[data-cell-kind="terminal"]')?.getAttribute('aria-label')).toContain('studio · els');
  expect(memory.get(LAST_LAUNCHER_KEY)).toBe('els:studio');
  // closing the last one brings the picker back
  await act(async () => { host.querySelector<HTMLButtonElement>('[data-cell-kind="terminal"] button[aria-label="Close cell"]')!.click(); });
  expect(host.querySelector('[data-terminal-picker]')).not.toBeNull();
});
