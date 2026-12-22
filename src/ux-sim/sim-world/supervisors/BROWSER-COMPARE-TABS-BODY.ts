import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import comparison from '../../../../graphs/policies/browser-comparison.json';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { applyBrowserSelection, BROWSER_SELECTION_EVENT, BROWSER_SELECTION_MAX_CHARS, type BrowserSelectionDetail } from '../../../../apps/pwa/src/lib/browser-selection-chip.js';
import { composeTurnText, formatLocalNote, type LocalNote } from '../../../../apps/pwa/src/lib/local-note-attach.js';
import { rig, lastToolbarState } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-COMPARE-TABS-BODY',
  title: 'Compare three tabs from the menu through the outgoing chat turn',
  async run(ctx) {
    const r = rig(ctx.universeRoot);
    const { pane } = r;
    const origin = new URL(desktopBrowserPolicy().pane.searchUrl).origin;
    const prices = ['71539', '82641', '93752'];
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('supervisors.check', { name, pass });
      if (!pass) failures.push(name);
    };
    let unread = false;
    pane.openForPerson(origin);
    pane.newPersonTab(origin + '/b', true);
    pane.newPersonTab(origin + '/c', true);
    pane['personTabs'].forEach((tab, i) => {
      const { document } = new JSDOM(`<title>Offer</title><h1>Plan</h1>
        <p>${'description '.repeat(BROWSER_SELECTION_MAX_CHARS / 'description '.length + 1)}</p>
        <p>Offer ${i} includes delivery</p>
        <table><tr><th>Price</th><td>${prices[i]}</td></tr>
        <tr><th>Password</th><td>privateCell</td></tr></table>
        <div hidden>privateHidden</div><h2 style="display:none">privateHeading</h2>
        <p style="opacity:0">privateInvisible</p><input value="privateField">
        <textarea>privateArea</textarea><div contenteditable>privateEdit</div>
        <details><summary>More</summary>privateClosed</details><span aria-hidden="true">privateAria</span>
        <p>secret=<span>privateToken</span></p><p>password="private phrase"</p>
        <p>secret=-----BEGIN PRIVATE KEY-----<br>privateBlock<br>-----END PRIVATE KEY-----</p>
        <p>sk-${'privateKey'.repeat(i === 1 ? comparison.maxChars / 'privateKey'.length : 3)}</p>
        <p>After masking</p>
        <p>${i === 1 ? 'long '.repeat(comparison.maxChars) : ''}END</p>`).window;
      document.querySelector('input')!.select();
      Object.assign(tab.view.webContents.debugger, {
        async sendCommand(method: string, params?: Record<string, unknown>) {
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'top' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
          if (method !== 'Runtime.evaluate' || !params) return {};
          if (unread && i === 1) return { exceptionDetails: {} };
          return { result: { value: runInNewContext(String(params.expression), { document }) } };
        },
      });
    });
    const chat = new EventTarget();
    const turns: string[] = [];
    const texts = new Map<string, string>();
    chat.addEventListener(BROWSER_SELECTION_EVENT, event => {
      const detail = (event as CustomEvent<BrowserSelectionDetail>).detail;
      check('masked before dispatch', !String(detail.text).includes('private'));
      const chips = applyBrowserSelection<LocalNote['meta']>(detail, [], texts, note => note.meta);
      if (!chips) return;
      const notes = chips.map(chip => formatLocalNote(chip.filename, texts.get(chip.id)!));
      turns.push(composeTurnText({ notes, attachLines: [], text: 'Compare' }));
      event.preventDefault();
    });
    pane['window'].webContents.executeJavaScript = async code => runInNewContext(code, { window: chat, CustomEvent });
    const click = async () => {
      pane['onToolbar']({ cmd: 'menu' });
      r.menus.at(-1)?.find(item => item.label === 'Compare First Three Web Tabs')?.click?.();
      await new Promise<void>(resolve => setImmediate(resolve));
    };
    for (let pass = 0; pass < prices.length; pass++) {
      await click();
      const turn = turns[pass] ?? '';
      check('mask before cutting', turn.split('After masking').length === prices.length + 1);
      check('all body-only prices and prose reach chat', prices.every((price, i) =>
        turn.includes('Price\t' + price) && turn.includes(`Offer ${i} includes delivery`)));
      check('only second tab clipped', /Tab 2\n[^]*\[truncated\]\n\nTab 3\n/.test(turn)
        && turn.split('[truncated]').length === 2 && String(lastToolbarState(r, 'note')).endsWith('truncated tabs: 2'));
      check('one bounded masked chip', texts.size === 1 && [...texts.values()][0]!.length <= comparison.maxChars && !turn.includes('private'));
    }
    unread = true;
    await click();
    check('unread tab cancels whole dispatch', turns.length === prices.length && r.logs.at(-1)?.includes('outcome=unreadable') === true);
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];
