// The actual CellShell and file button, with only the browser and daemon faked.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseHTML } from 'linkedom';
import { CellShell } from '../../../../apps/pwa/src/components/cells/CellShell';
import { FileAttachButton } from '../../../../apps/pwa/src/components/terminal/FileAttachButton';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { DESKTOP_VIEW_STORAGE_KEY } from '../../../../apps/pwa/src/lib/desktop-view';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { act, createElement } = pwa('react');
const { createRoot } = pwa('react-dom/client');

export async function renderCellAndAttach(locale: 'ko-KR' | 'en-US', Shell = CellShell) {
  const keys = ['window', 'document', 'HTMLElement', 'Node', 'Event', 'CustomEvent', 'navigator', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const put = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
  const memory = new Map<string, string>([[DESKTOP_VIEW_STORAGE_KEY, 'full']]);
  const storage = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
  Object.assign(window, { localStorage: storage, innerWidth: 1440, location: { search: '', origin: 'https://app.elanous.local', pathname: '/app/chat/' } });
  class NoResize { observe() {} disconnect() {} }
  for (const [key, value] of Object.entries({ window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent, navigator: { language: locale, platform: 'MacIntel', userAgent: 'Electron' }, ResizeObserver: NoResize, IS_REACT_ACT_ENVIRONMENT: true })) put(key, value);
  const host = window.document.getElementById('root')!;
  const root = createRoot(host);
  const daemon = { client: { fetchJson: async () => ({}) }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 's', setSessionId() {}, setConfig() {} };
  try {
    await act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon }, createElement('div', null,
      createElement(Shell, { desktopSpaces: true, navigation: () => null, Terminal: () => null, children: 'chat' }),
      createElement(FileAttachButton, { named: true }), createElement(FileAttachButton, { onLocalFiles: () => {} })) )));
    await act(async () => { window.dispatchEvent(new window.CustomEvent('elanous:select-desktop-mode', { detail: 'terminal' })); });
    const named = [...host.querySelectorAll('button')].map(b => ({ label: b.getAttribute('aria-label'), title: b.getAttribute('title'), text: b.textContent ?? '' }));
    return named;
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete (globalThis as Record<string, unknown>)[key];
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-SHELL-ATTACH-KOREAN',
  title: 'CellShell buttons and FileAttachButton tooltip speak Korean while English stays unchanged',
  async run(ctx) {
    const ko = await renderCellAndAttach('ko-KR');
    const en = await renderCellAndAttach('en-US');
    for (const expected of [
      { label: '브라우저 열기', title: '오른쪽에 브라우저 열기 (⌘⇧B)', text: ' 브라우저' },
      { label: '브라우저를 칸으로 열기', title: '브라우저를 가운데 칸으로 열기', text: ' 칸으로 열기' },
      { label: '새 터미널 칸', title: '새 터미널 칸 (⌘T)', text: ' 터미널' },
      { label: '파일 붙이기', title: '파일 붙이기 (여러 개 고를 수 있음)', text: '파일 · 사진' },
      { label: '파일 붙이기', title: '메모 붙이기 (txt·md·docx 알려진 형식만 · 파일당 100KB · 합계 300KB까지)', text: '' },
    ]) assert.ok(ko.some(b => JSON.stringify(b) === JSON.stringify(expected)), `Korean button missing: ${JSON.stringify(expected)}`);
    for (const expected of [
      { label: 'Open the browser', title: 'Open the browser on the right side (⌘⇧B)', text: ' Browser' },
      { label: 'Open the browser as a cell', title: 'Open the browser as a cell in the centre', text: ' Open as cell' },
      { label: 'New terminal cell', title: 'New terminal cell (⌘T)', text: ' Terminal' },
      { label: 'attach files', title: 'Attach files', text: 'Files and photos' },
      { label: 'attach files', title: 'attach notes (Only txt, md and docx · 100 KB each · 300 KB together)', text: '' },
    ]) assert.ok(en.some(b => JSON.stringify(b) === JSON.stringify(expected)), `English button missing: ${JSON.stringify(expected)}`);
    ctx.recorder.event('cell-and-attach.languages', { ko, en });
    return { ok: true };
  },
}];