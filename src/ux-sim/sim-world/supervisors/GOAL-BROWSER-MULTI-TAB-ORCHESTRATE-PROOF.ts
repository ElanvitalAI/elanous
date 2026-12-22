import { JSDOM } from 'jsdom';
import { runInNewContext } from 'node:vm';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { compareTabsToChat } from '../../../../apps/desktop/src/browser-multi-tab.js';
import { applyBrowserSelection, BROWSER_SELECTION_EVENT, type BrowserSelectionDetail } from '../../../../apps/pwa/src/lib/browser-selection-chip.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-MULTI-TAB-ORCHESTRATE-PROOF',
  title: 'Three concurrent human tab reads produce one guarded comparison card',
  async run(ctx) {
    const r = rig(ctx.universeRoot);
    const { pane } = r;
    const origin = new URL(desktopBrowserPolicy().pane.searchUrl).origin;
    pane.openForPerson(`${origin}/one`);
    pane.newPersonTab(`${origin}/two`, true);
    pane.newPersonTab(`${origin}/three`, true);
    const tabs = pane['personTabs'].slice();
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('supervisors.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started = 0;
    const pages: Document[] = [];
    let navigate = false;
    let malformed = false;
    tabs.forEach((tab, index) => {
      const { document } = new JSDOM(`<title>Report ${index + 1}</title><p>Finding ${index + 1} password=hiddenValue</p><input type="password">`).window;
      pages.push(document);
      Object.assign(tab.view.webContents.debugger, {
        async sendCommand(method: string, params?: Record<string, unknown>) {
          if (method === 'Page.getFrameTree') { started++; await gate; return { frameTree: { frame: { id: 'top' } } }; }
          if (method === 'Page.createIsolatedWorld') return { executionContextId: params?.worldName === 'elanous-page-context' ? 1 : 2 };
          if (method !== 'Runtime.evaluate' || !params) return {};
          if (navigate && index === 2 && params.contextId === 2) {
            const wc = r.views.find(view => view.webContents.getURL() === `${origin}/one`)!.webContents;
            wc.emit('did-start-navigation', {}, wc.getURL(), false, true);
          }
          return { result: { value: malformed && index === 1 ? {} : runInNewContext(String(params.expression), { document }) } };
        },
      });
    });
    const chat = new EventTarget();
    const deliveries: BrowserSelectionDetail[] = [];
    const texts = new Map<string, string>();
    const accept = (event: Event) => {
      const detail = (event as CustomEvent<BrowserSelectionDetail>).detail;
      deliveries.push(detail);
      if (applyBrowserSelection(detail, [], texts, note => note.meta)) event.preventDefault();
    };
    chat.addEventListener(BROWSER_SELECTION_EVENT, accept);
    pane['window'].webContents.executeJavaScript = async code => runInNewContext(code, { window: chat, CustomEvent });
    pane['onToolbar']({ cmd: 'menu' });
    const row = r.menus.at(-1)?.find(item => item.label === 'Compare First Three Web Tabs');
    check('menu is enabled', row?.enabled === true);
    row?.click?.();
    await new Promise<void>(resolve => setImmediate(resolve));
    check('three reads pending together, no early card', started === 3 && deliveries.length === 0);
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
    const text = [...texts.values()][0] ?? '';
    check('one result card carries all three findings', deliveries.length === 1 && texts.size === 1
      && [1, 2, 3].every(n => text.includes(`Report ${n}`) && text.includes(`Finding ${n}`)) && !text.includes('hiddenValue'));
    const refuse = async (name: string) => {
      const before = deliveries.length;
      check(name, await compareTabsToChat.call(pane) === 'unreadable' && deliveries.length === before);
    };
    pages[1]!.querySelector('input')!.focus();
    await refuse('password in one tab cancels entire comparison');
    pages[1]!.querySelector('input')!.blur();
    navigate = true;
    await refuse('earlier tab reload while final guard runs cancels comparison');
    navigate = false;
    malformed = true;
    await refuse('malformed read produces no partial card');
    malformed = false;
    chat.removeEventListener(BROWSER_SELECTION_EVENT, accept);
    check('no listening chat is reported', await compareTabsToChat.call(pane) === 'no-chat');
    pane.show(false);
    await pane.agentAction('open', { url: origin });
    check('agent space refused', await compareTabsToChat.call(pane) === 'no-tabs');
    // proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a; no process is spawned.
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
