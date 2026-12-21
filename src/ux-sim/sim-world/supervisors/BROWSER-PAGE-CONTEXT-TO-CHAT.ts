// Run the production CDP expressions and renderer dispatch against synthetic DOM events.
import { runInNewContext } from 'node:vm';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { applyBrowserSelection, BROWSER_SELECTION_EVENT, type BrowserSelectionDetail } from '../../../../apps/pwa/src/lib/browser-selection-chip.js';
import { rig, lastToolbarState } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PAGE-CONTEXT-TO-CHAT',
  title: 'Send one masked page chip from a human tab and refuse unsafe or stale selections',
  async run(ctx) {
    const r = rig(ctx.universeRoot);
    const { pane } = r;
    const url = new URL('/private?session=hidden#anchor', desktopBrowserPolicy().pane.searchUrl);
    pane.openForPerson(url.href);
    const page = r.views.find(v => v.webContents.getURL() === url.href)!.webContents;
    let selection = 'Revenue rose';
    let password = false;
    let reloadDuringGuard = false;
    let long = false;
    const document = {
      title: 'Report',
      get activeElement() {
        return password ? { matches: (selector: string) => selector.includes('password'),
          value: selection, selectionStart: 0, selectionEnd: selection.length } : null;
      },
      getSelection: () => selection,
      defaultView: { getSelection: () => ({ rangeCount: 0 }) },
      querySelectorAll(selector: string) {
        if (selector.includes('h1')) return long
          ? Array.from({ length: 12 }, () => ({ tagName: 'H1', textContent: 'x'.repeat(90) }))
          : [{ tagName: 'H2', textContent: 'Sales' }];
        return [{ tagName: 'MAIN', getAttribute: () => null }];
      },
    };
    const read = 1;
    const guard = 2;
    Object.assign(page.debugger, {
      async sendCommand(method: string, params?: Record<string, unknown>) {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top' } } };
        if (method === 'Page.createIsolatedWorld' && params?.frameId === 'top') {
          return { executionContextId: params.worldName === 'elanous-page-context' ? read : guard };
        }
        if (method !== 'Runtime.evaluate' || !params) return {};
        const value = runInNewContext(String(params.expression), { document });
        if (reloadDuringGuard && params.contextId === guard) {
          page.emit('did-start-navigation', {}, url.href, false, true);
        }
        return { result: { value } };
      },
    });

    const chat = new EventTarget();
    const texts = new Map<string, string>();
    const deliveries: BrowserSelectionDetail[] = [];
    let scripts = 0;
    const accept = (event: Event) => {
      const { detail } = event as CustomEvent<BrowserSelectionDetail>;
      deliveries.push(detail);
      if (applyBrowserSelection(detail, [], texts, note => note.meta)) event.preventDefault();
    };
    chat.addEventListener(BROWSER_SELECTION_EVENT, accept);
    pane['window'].webContents.executeJavaScript = async code => {
      scripts++;
      return runInNewContext(code, { window: chat, CustomEvent });
    };
    const failures: string[] = [];
    function check(name: string, pass: boolean) {
      ctx.recorder.event('supervisors.check', { name, pass });
      if (!pass) failures.push(name);
    }

    pane['onToolbar']({ cmd: 'menu' });
    const row = r.menus.at(-1)?.find(item => item.label === 'Send Page to Chat');
    check('explicit action', row?.enabled === true && scripts === 0);
    row?.click?.();
    // The menu discards the promise. Drain the synthetic CDP microtasks before inspecting the chat.
    await new Promise<void>(resolve => setImmediate(resolve));
    const expected = `Page: Report\nOrigin: ${url.origin}\nSelection: Revenue rose\nOutline:\n  h2 Sales\nLandmarks: main`;
    check('one accepted page', scripts === 1 && deliveries.length === 1 && deliveries[0]?.kind === 'page'
      && deliveries[0].url === url.origin && deliveries[0].text === expected
      && texts.size === 1 && [...texts.values()][0] === `${url.hostname}\n${expected}`);

    async function refuse(name: string, expectedOutcome: string) {
      const before = scripts;
      const outcome = await pane.sendPageToChat();
      check(name, outcome === expectedOutcome && scripts === before);
    }
    password = true;
    await refuse('password', 'password');
    password = false;
    reloadDuringGuard = true;
    await refuse('same URL reload during password check', 'stale');
    reloadDuringGuard = false;

    selection = 'public password=hiddenValue';
    const masked = await pane.sendPageToChat();
    const detail = deliveries.at(-1);
    check('masked before dispatch', masked === 'sent' && deliveries.length === 2 && detail?.url === url.origin
      && String(detail.text).includes('Selection: public') && !JSON.stringify(detail).includes('hidden'));
    long = true;
    selection = 'word '.repeat(200);
    const bounded = await pane.sendPageToChat();
    const text = String(deliveries.at(-1)?.text);
    check('selection and chip limits', bounded === 'sent' && deliveries.length === 3
      && text.split('\n')[2] === `Selection: ${'word '.repeat(60)}…` && text.length === 1001 && text.endsWith('…'));

    chat.removeEventListener(BROWSER_SELECTION_EVENT, accept);
    const before = scripts;
    check('no chat', await pane.sendPageToChat() === 'no-chat' && scripts === before + 1
      && lastToolbarState(r, 'note') === 'Open a chat to attach this');
    pane.show(false);
    await pane.agentAction('open', { url: url.origin });
    await refuse('agent tab', 'agent-tab');
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
