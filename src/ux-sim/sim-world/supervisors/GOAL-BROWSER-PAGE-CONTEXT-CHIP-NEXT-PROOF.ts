import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { applyBrowserSelection, BROWSER_SELECTION_EVENT } from '../../../../apps/pwa/src/lib/browser-selection-chip.js';
import type { LocalNote } from '../../../../apps/pwa/src/lib/local-note-attach.js';
import { rig, lastToolbarState } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-PAGE-CONTEXT-CHIP-NEXT-PROOF',
  title: 'Selected table cells become one local chip through the native menu',
  async run(ctx) {
    const r = rig(ctx.universeRoot);
    const url = desktopBrowserPolicy().pane.searchUrl;
    r.pane.openForPerson(url);
    const page = r.views.find(v => v.webContents.getURL() === url)!.webContents;
    const dom = new JSDOM('<p>Plain selection</p><table><tbody><tr><td>Excluded Item</td><td>Count</td></tr><tr><td>Apples</td><td>12 hidden</td></tr><tr><td>Unselected</td></tr></tbody></table>');
    const document = dom.window.document;
    const cells = document.querySelectorAll('td');
    function selectTable() {
      const range = document.createRange();
      range.setStart(cells[0].firstChild!, 'Excluded '.length);
      range.setEnd(cells[3].firstChild!, '12'.length);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
    }
    let reload = false;
    Object.assign(page.debugger, {
      async sendCommand(method: string, params?: Record<string, unknown>) {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method !== 'Runtime.evaluate' || !params) return {};
        const value = runInNewContext(String(params.expression), { document });
        if (reload) page.emit('did-start-navigation', {}, url, false, true);
        return { result: { value } };
      },
    });
    const chat = new EventTarget();
    const texts = new Map<string, string>();
    let pending: LocalNote['meta'][] = [];
    let dispatches = 0;
    const accept = (event: Event) => {
      pending = applyBrowserSelection((event as CustomEvent).detail, pending, texts, note => note.meta) ?? pending;
      event.preventDefault();
    };
    chat.addEventListener(BROWSER_SELECTION_EVENT, accept);
    r.pane['window'].webContents.executeJavaScript = async code => {
      dispatches++;
      return runInNewContext(code, { window: chat, CustomEvent });
    };
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('supervisors.check', { name, pass });
      if (!pass) failures.push(name);
    };
    function menu() {
      page.emit('context-menu', {}, { selectionText: document.getSelection()!.toString() });
      return r.menus.at(-1)?.find(item => item.label === 'Ask Elanous about This');
    }
    async function ask() {
      menu()?.click?.();
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    try {
      selectTable();
      const action = menu();
      check('menu alone sends nothing', dispatches === 0 && pending.length === 0);
      action?.click?.();
      await new Promise<void>(resolve => setImmediate(resolve));
      check('one table chip with only selected cell text', dispatches === 1 && pending.length === 1
        && pending[0].filename.startsWith('Table')
        && texts.get(pending[0].id) === `${new URL(url).hostname}\nItem\tCount\nApples\t12`);
      await ask();
      check('repeat replaces rather than appends', pending.length === 1 && texts.size === 1);
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('p')!);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(range);
      await ask();
      check('plain selection replaces table', pending.length === 1 && texts.size === 1
        && pending[0].filename.startsWith('Selection') && [...texts.values()][0].endsWith('\nPlain selection'));
      selectTable();
      cells[2].textContent = 'token=secretCanary12345';
      await ask();
      check('table secrets masked', pending[0].filename.startsWith('Table')
        && ![...texts.values()].join('').includes('secretCanary12345'));
      const before = dispatches;
      const password = document.createElement('input');
      password.type = 'password';
      document.body.append(password);
      password.focus();
      await ask();
      check('password refused', dispatches === before);
      password.remove();
      reload = true;
      await ask();
      check('reload during extraction refused', dispatches === before);
      reload = false;
      chat.removeEventListener(BROWSER_SELECTION_EVENT, accept);
      await ask();
      check('missing chat gives recovery notice', lastToolbarState(r, 'note') === 'Open a chat to attach this');
      return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
    } finally { dom.window.close(); }
  },
}];
