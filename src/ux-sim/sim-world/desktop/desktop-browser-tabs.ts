// ELANOUS-BROWSER-TABS (대표 12-06 14:1x «탭 드래그/고정») — sim scene over the REAL BrowserPane with the fake devices.
// Done-when: Dragging a tab reorders the strip; pinned tabs stay first (a drag never crosses the pinned/unpinned line).
// Done-when: Pin moves a tab to the pinned group and remembers its address; Unpin moves it back.
// Done-when: The tab's menu: Pin/Unpin · Duplicate · Reload · Close · Close Other Tabs (pinned tabs stay).
// Done-when: After a restart the pinned tabs come back before the first tab (the first tab stays the shown one); a ⌘N window does not re-open them.
// Done-when: A pinned tab that navigates keeps its new address for next time.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { toolbarTabs } from '../../../harness/browser-act-tabs.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, mountToolbar, rig, toolbarOf, type Rig } from './fake-desktop-browser.js';

const strip = (r: Rig) => (lastToolbarState(r, 'tabs') as Array<{ url: string; pinned: boolean; active: boolean }>).map((t) => `${t.pinned ? '📌' : ''}${t.url.replace(/^https:\/\//, '').replace(/\/$/, '')}${t.active ? '*' : ''}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-TABS',
  title: 'Tabs can be dragged and pinned; pinned tabs come back next time',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown, event = 'desktop.check') => {
      ctx.recorder.event(event, { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = desktopBrowserPolicy();
    const home = join(ctx.universeRoot, 'home-tabs');
    const pinnedFile = join(home, '.elanous', 'desktop', policy.chrome.pinnedFile);
    const r = rig(home);
    const nav = (target: string) => toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, target);
    r.pane.openForPerson('https://a.example/');
    r.pane.newPersonTab('https://b.example/', true);
    r.pane.newPersonTab('https://c.example/', true);
    const toolbar = await mountToolbar(r);
    try {
      const tabs = toolbarTabs(toolbar.window);
      check('dragover accepts the toolbar tab payload', tabs.drag(2, 0), true, 'desktop.toolbar.check');
      check('dragging a tab reorders the strip', strip(r), ['c.example*', 'a.example', 'b.example']);
      const menuFor = (index: number) => {
        const before = r.menus.length;
        tabs.contextMenu(index);
        return r.menus[before] ?? [];
      };
      menuFor(2).find((m) => m.label === 'Pin Tab')!.click!();
      check('pin moves the tab first and remembers it', { strip: strip(r), file: JSON.parse(readFileSync(pinnedFile, 'utf8')) }, { strip: ['📌b.example', 'c.example*', 'a.example'], file: ['https://b.example/'] });
      tabs.drag(2, 0);
      check('an unpinned tab cannot be dragged in front of a pinned one', strip(r), ['📌b.example', 'a.example', 'c.example*']);
      menuFor(2).find((m) => m.label === 'Pin Tab')!.click!();
      tabs.drag(0, 2);
      check('a pinned tab stays inside the pinned group', strip(r), ['📌c.example*', '📌b.example', 'a.example']);
      check('bad drag commands are refused', [nav('elanous-browser://tabmove?u=x'), strip(r)][1], ['📌c.example*', '📌b.example', 'a.example']);

      // The tab's menu.
      const menu = menuFor(2);
      check('right-click opens the native tab menu', menu.length > 0, true, 'desktop.toolbar.check');
      check('the tab menu', menu.map((m) => m.label ?? '—'), ['Pin Tab', 'Duplicate Tab', 'Reload', '—', 'Close Tab', 'Close Other Tabs']);
      menu.find((m) => m.label === 'Duplicate Tab')!.click!();
      check('Duplicate Tab opens the same page in a new tab', strip(r), ['📌c.example', '📌b.example', 'a.example', 'a.example*']);
      menuFor(2).find((m) => m.label === 'Close Other Tabs')!.click!();
      check('Close Other Tabs keeps the pinned tabs', strip(r), ['📌c.example', '📌b.example', 'a.example*']);
      check('the pinned tab menu says Unpin', menuFor(0)[0]?.label, 'Unpin Tab');

      // A pinned tab navigates: next time it opens at the new address.
      const pinnedB = r.views.find((v) => v.webContents.loads.includes('https://b.example/'))!;
      void pinnedB.webContents.loadURL('https://b.example/inbox');
      check('a pinned tab keeps its new address', JSON.parse(readFileSync(pinnedFile, 'utf8')), ['https://c.example/', 'https://b.example/inbox']);

      // A single-page app moves in page (pushState / #hash): the pinned address follows.
      pinnedB.webContents.url = 'https://b.example/inbox#thread-7';
      pinnedB.webContents.emit('did-navigate-in-page', {}, pinnedB.webContents.url, true);
      check('a pinned tab keeps an in-page address (SPA)', JSON.parse(readFileSync(pinnedFile, 'utf8'))[1], 'https://b.example/inbox#thread-7');
      // Restart: pinned tabs come back before the first tab, which stays shown.
      const again = rig(home);
      again.pane.openForPerson('https://start.example/');
      check('after a restart the pinned tabs come back first; the first tab stays shown', strip(again), ['📌c.example', '📌b.example/inbox#thread-7', 'start.example*']);
      // While a restored pinned tab is still loading (no address yet), another pin change keeps its address in the file.
      const loadingTab = again.views.find((v) => v.webContents.loads.includes('https://c.example/'))!;
      loadingTab.webContents.url = 'about:blank';
      again.pane.togglePin(2);
      check('a still-loading restored pinned tab keeps its address when pins change', JSON.parse(readFileSync(pinnedFile, 'utf8')), ['https://c.example/', 'https://b.example/inbox#thread-7', 'https://start.example/']);
      again.pane.togglePin(2);
      loadingTab.webContents.url = 'https://c.example/';
      // A ⌘N window opens with just its own tab.
      again.pane.newWindow();
      check('a ⌘N window does not re-open the pinned tabs', again.pane['extraWindows'].size === 1 && [...again.pane['extraWindows']][0]!.pane['personTabs'].length, 1);
      // Unpin both: nothing comes back next time.
      again.pane.togglePin(0);
      again.pane.togglePin(0);
      check('unpinned tabs are forgotten', JSON.parse(readFileSync(pinnedFile, 'utf8')), []);

      if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
      return { ok: true };
    } finally {
      toolbar.close();
    }
  },
}];
