import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ROOMS-PAGE-SPEAKS-KOREAN', title: 'Rooms speaks the app language',
  async run() {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/app/rooms' });
    const win = dom.window;
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries({ window: win, document: win.document, localStorage: win.localStorage, navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    Object.defineProperty(win.HTMLElement.prototype, 'scrollIntoView', { configurable: true, value() {} });
    const failures: string[] = [];
    const check = (name: string, ok: boolean, detail: string) => { if (!ok) failures.push(`${name}: ${detail}`); };
    try {
      const { createElement, act } = requirePwa('react');
      const { createRoot } = requirePwa('react-dom/client');
      const { default: Page } = await import('../../../../apps/pwa/src/app/rooms/page');
      const { DaemonContext } = await import('../../../../apps/pwa/src/components/providers/DaemonProvider');
      const room = { id: 'r', space: 's', title: 'Project Alpha', lastSeq: 2, lastAt: Date.now(), members: [{ address: 'human:me', name: 'Mina' }], agents: [], pins: [] };
      const messages = [{ id: 'm1', seq: 1, at: Date.now(), kind: 'say', from: 'human:me', fromKind: 'human', body: 'Hello world' }, { id: 'm2', seq: 2, at: Date.now(), kind: 'say', from: 'human:me', fromKind: 'human', body: 'A reply', replyTo: 'm1', thread: 'm1' }];
      let mode: 'empty' | 'room' | 'error' = 'empty';
      const client = { fetchJson: async (path: string) => {
        if (mode === 'error') throw new Error('Failed to fetch');
        if (path === '/v1/rooms') return { me: { address: 'human:me' }, spaces: [{ id: 's', name: 'Workspace' }], rooms: mode === 'room' ? [room] : [] };
        if (path === '/v1/rooms/agents') return { agents: [], families: [] };
        if (path.includes('/messages?')) return new Promise(() => {});
        if (path.includes('/messages')) return { messages, working: [], lastSeq: 2 };
        return {};
      } };
      const root = createRoot(win.document.getElementById('root'));
      const mount = async (locale: string, next: typeof mode) => {
        mode = next; Object.defineProperty(win.navigator, 'language', { configurable: true, value: locale });
        await act(async () => { root.render(null); });
        await act(async () => { root.render(createElement(DaemonContext.Provider, { value: { client } }, createElement(Page))); await new Promise(r => setTimeout(r, 10)); });
      };
      const text = () => win.document.body.textContent ?? '';
      const click = async (label: string) => { const el = win.document.querySelector(`[aria-label="${label}"]`) as HTMLElement | null; await act(async () => { el?.click(); }); return !!el; };
      await mount('ko-KR', 'empty');
      check('C1 empty Korean', text().includes('첫') && !/Create|No rooms|Direct messages|Enable room|Jump to/.test(text()), text());
      await mount('ko-KR', 'room');
      check('E2 user content unchanged', text().includes('Project Alpha') && text().includes('Hello world'), text());
      check('C1 room Korean', !/Invite a bot|Direct messages|People & agents|Add a topic|Reply in thread|Today|Send/.test(text()), text());
      const labels = [...win.document.querySelectorAll('[aria-label], [placeholder], [title]')].map(el => [el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title')].join(' ')).join(' ');
      check('C1 accessible labels Korean', !/New room|Message actions|More actions|Add reaction|Message #|React |Rooms/.test(labels), labels);
      const threadButton = [...win.document.querySelectorAll('button')].find(b => b.textContent === '스레드에서 답장');
      await act(async () => { threadButton?.click(); });
      check('C1 thread opens', !!win.document.querySelector('[aria-label="스레드"]') && !!win.document.querySelector('[placeholder="답장…"]'), text());
      check('C1 menu opens', await click('더 보기'), text());
      check('C1 menu Korean', text().includes('방에 고정') && !text().includes('Pin to room'), text());
      await mount('en-US', 'room');
      check('C2 English unchanged', text().includes('Invite a bot') && text().includes('Direct messages') && text().includes('Hello world'), text());
      await mount('ko-KR', 'error');
      check('E1 failed load Korean', !text().includes('Failed to fetch') && !text().includes('Rooms are not available'), text());
      await act(async () => root.unmount());
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally {
      for (const key of ['window', 'document', 'localStorage', 'navigator', 'HTMLElement', 'Element', 'IS_REACT_ACT_ENVIRONMENT']) { const d = originals[key]; if (d) Object.defineProperty(globalThis, key, d); else delete (globalThis as Record<string, unknown>)[key]; }
      dom.window.close();
    }
  },
}];
