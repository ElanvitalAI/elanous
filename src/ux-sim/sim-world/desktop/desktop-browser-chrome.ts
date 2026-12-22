// ELANOUS-BROWSER-CHROME (대표 12-06 «거의 브라우저에 준하는 형태로») — sim scene over the REAL BrowserPane with the fake desktop
// browser devices (fake-desktop-browser.ts).
// Done-when: ⌘T / the strip's + / ⌘-click open the person's tabs (background tab stays behind) · ⌃Tab cycles (agent tab last) · ⌘W closes, the last closes the browser.
// Done-when: ⌘F finds with «n of m», says «No matches», steps, and closes.
// Done-when: ⌘+ / ⌘- / ⌘0 zoom per site, remembered after a restart, other sites untouched.
// Done-when: Downloads never overwrite («report (1).pdf») and are listed in the ⋯ menu · History lists and reopens pages · Copy Address.
// Done-when: Browser keys are taken only by the browser views (plain letters and unknown chords pass through) · the agent's tab is never one of the person's tabs.
// Done-when: ⌘N pops out a new window docked, and opens a new tab when one window is already out.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { BROWSER_SHORTCUTS } from '../../../../apps/desktop/src/browser-keymap.js';
import type { MenuItem } from '../../../../apps/desktop/src/browser-pane.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, toolbarOf, type FakeView, type Rig } from './fake-desktop-browser.js';

const mod = process.platform === 'darwin' ? { meta: true } : { control: true };
const personPages = (r: Rig): FakeView[] => r.views.slice(1).filter((v) => !v.webContents.closed && v.webContents.session.partition.startsWith('persist:') && v !== agentView(r));
let agentRef: FakeView | null = null;
const agentView = (_r: Rig) => agentRef;
const item = (menu: MenuItem[], ...path: string[]): MenuItem | undefined => {
  let rows: MenuItem[] | undefined = menu;
  let found: MenuItem | undefined;
  for (const label of path) { found = rows?.find((m) => m.label?.startsWith(label)); rows = found?.submenu; }
  return found;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-CHROME',
  title: 'Built-in browser gets browser-grade chrome — tabs, find, per-site zoom, downloads, history, keys that stay in the browser',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = desktopBrowserPolicy();
    const home = join(ctx.universeRoot, 'home-chrome');

    // Tabs.
    const r = rig(home);
    agentRef = null;
    r.pane.openForPerson('https://docs.example/');
    const first = r.views[1]!;
    const takenT = first.webContents.press({ key: 't', ...mod });
    const second = r.views[2]!;
    check('⌘T opens a second tab of the person and shows the strip', {
      taken: takenT, tabs: personPages(r).length, shownIsNew: second.parent === r.mainRoot && first.parent !== r.mainRoot,
      strip: lastToolbarState(r, 'strip'), focusAddress: lastToolbarState(r, 'focusAddress'),
    }, { taken: true, tabs: 2, shownIsNew: true, strip: policy.chrome.tabStripHeightPx, focusAddress: true });
    // ⌘-click in the first tab → a background tab; target=_blank (foreground) → shown.
    r.pane['selectPersonTab'](0);
    const bg = first.webContents.openHandler!({ url: 'https://docs.example/a', disposition: 'background-tab' }) as { action: string };
    const bgView = r.views[3]!;
    check('⌘-click opens a background tab (the current page stays)', { action: bg.action, loads: bgView.webContents.loads, firstStillShown: first.parent === r.mainRoot, tabs: personPages(r).length },
      { action: 'deny', loads: ['https://docs.example/a'], firstStillShown: true, tabs: 3 });
    first.webContents.openHandler!({ url: 'https://docs.example/b', disposition: 'foreground-tab' });
    check('target=_blank opens and shows a new tab', { shown: r.views[4]!.parent === r.mainRoot, tabs: personPages(r).length }, { shown: true, tabs: 4 });
    check('sized sign-in popups stay popups', (first.webContents.openHandler!({ url: 'https://accounts.google.com/o/oauth2/auth', disposition: 'new-window' }) as { action: string }).action, 'allow');
    // A background tab's navigation or closing never ends the shown tab's verification-code look (one look per tab).
    {
      const watches = r.pane['otpWatches'] as Map<unknown, unknown>;
      const shownTab = (r.pane['tabs'] as { human: unknown }).human;
      watches.set(shownTab, { host: 'docs.example', url: 'https://docs.example/b', sinceMs: 0, untilMs: 1, code: null, done: false });
      void bgView.webContents.loadURL('https://docs.example/c');
      r.pane['closePersonTab'](personPages(r).indexOf(bgView));
      check('background tab navigation / close keeps the shown tab\'s code look', { kept: watches.has(shownTab), tabs: personPages(r).length }, { kept: true, tabs: 3 });
      watches.delete(shownTab);
      first.webContents.openHandler!({ url: 'https://docs.example/a', disposition: 'background-tab' });
    }
    // ⌃Tab cycles: 4 person tabs + the agent tab last.
    await r.pane.agentAction('open', { url: 'https://shop.example/' });
    agentRef = r.views.find((v) => v.webContents.loads.includes('https://shop.example/'))!;
    r.pane['selectPersonTab'](3);
    const ctrlTab = (shift = false) => toolbarOf(r).webContents.press({ key: 'Tab', control: true, ...(shift ? { shift: true } : {}) });
    ctrlTab();
    const onAgent = agentRef.parent === r.mainRoot;
    ctrlTab();
    const wrapped = first.parent === r.mainRoot;
    ctrlTab(true);
    check('⌃Tab / ⌃⇧Tab cycle the person\'s tabs then the agent\'s tab', { onAgent, wrapped, backToAgent: agentRef.parent === r.mainRoot, agentNotPersonTab: personPages(r).length },
      { onAgent: true, wrapped: true, backToAgent: true, agentNotPersonTab: 4 });
    // ⌘W on the agent's tab does not close it (it goes to the person's tab); ⌘W on a person tab closes it.
    agentRef.webContents.press({ key: 'w', ...mod });
    check('⌘W on the agent\'s tab only switches back', { agentAlive: !agentRef.webContents.closed, shownHuman: lastToolbarState(r, 'space') }, { agentAlive: true, shownHuman: 'human' });
    first.webContents.press({ key: 'w', ...mod });
    check('⌘W closes the person\'s tab', { tabs: personPages(r).length, firstClosed: first.webContents.closed }, { tabs: 3, firstClosed: true });
    const state = await r.pane.agentAction('state', {});
    check('the agent sees a count only, never the person\'s tabs', { personTabs: state.personTabs, agentUrl: state.url }, { personTabs: 3, agentUrl: 'https://shop.example/' });

    // Keys stay in the browser: plain letters and unknown chords pass through.
    check('plain keys and unknown chords pass to the page', {
      plain: second.webContents.press({ key: 't' }), shifted: second.webContents.press({ key: 'f', shift: true, ...mod }), alt: second.webContents.press({ key: 'f', alt: true, ...mod }),
    }, { plain: false, shifted: false, alt: false });
    check('only Shift keys are app-wide menu keys; ⌘T/W/L/R/F/N are browser-only', BROWSER_SHORTCUTS.filter((s) => s.scope === 'app').every((s) => s.accelerator.includes('Shift'))
      && ['CmdOrCtrl+T', 'CmdOrCtrl+W', 'CmdOrCtrl+L', 'CmdOrCtrl+R', 'CmdOrCtrl+F', 'CmdOrCtrl+N'].every((k) => BROWSER_SHORTCUTS.find((s) => s.accelerator === k)?.scope === 'browser'), true);

    // Find.
    r.pane['selectPersonTab'](0);
    const page = personPages(r)[0]!;
    page.webContents.text = 'apple pie, apple tart and an apple';
    page.webContents.press({ key: 'f', ...mod });
    check('⌘F opens the find bar (focused) and the strip', { finding: lastToolbarState(r, 'finding'), focus: lastToolbarState(r, 'focusFind') }, { finding: true, focus: true });
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://find?u=zzz');
    check('find with no match says so', lastToolbarState(r, 'findResult'), { matches: 0, ordinal: 0 });
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://find?u=apple');
    const firstHit = lastToolbarState(r, 'findResult');
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://findnext');
    const nextHit = lastToolbarState(r, 'findResult');
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://findprev');
    check('find counts and steps', { firstHit, nextHit, prevHit: lastToolbarState(r, 'findResult') },
      { firstHit: { matches: 3, ordinal: 1 }, nextHit: { matches: 3, ordinal: 2 }, prevHit: { matches: 3, ordinal: 1 } });
    // Enter typed before the debounced find arrived: the typed text is searched first.
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://findnext?u=tart');
    check('Enter right after typing searches the typed text', lastToolbarState(r, 'findResult'), { matches: 1, ordinal: 1 });
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://findclose');
    check('find closes', lastToolbarState(r, 'finding'), false);

    // Zoom per site.
    void page.webContents.loadURL('https://news.example/today');
    page.webContents.press({ key: '=', ...mod });
    page.webContents.press({ key: '+', shift: true, ...mod });
    const zoomed = page.webContents.zoomLevel;
    void page.webContents.loadURL('https://other.example/');
    const other = page.webContents.zoomLevel;
    void page.webContents.loadURL('https://news.example/later');
    check('⌘+ zooms the site; another site is untouched; back on the site the zoom returns', { zoomed, other, back: page.webContents.zoomLevel, note: lastToolbarState(r, 'note') },
      { zoomed: 2 * policy.chrome.zoomStep, other: 0, back: 2 * policy.chrome.zoomStep, note: 'Zoom 120%' });
    const restarted = rig(home);
    restarted.pane.openForPerson('https://news.example/');
    check('zoom persists for the site after a restart', restarted.views[1]!.webContents.zoomLevel, 2 * policy.chrome.zoomStep);
    page.webContents.press({ key: '0', ...mod });
    check('⌘0 resets (and forgets the site)', page.webContents.zoomLevel, 0);

    // Downloads: names never overwrite; listed in the ⋯ menu.
    const one = r.session.download('report.pdf', (p) => writeFileSync(p, 'a'), page.webContents);
    const two = r.session.download('report.pdf', (p) => writeFileSync(p, 'b'), page.webContents);
    toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://menu');
    const menu = r.menus.at(-1)!;
    const rows = item(menu, 'Downloads')?.submenu?.map((m) => m.label);
    item(menu, 'Downloads', 'report (1).pdf')?.click?.();
    check('a second download with the same name gets « (1)» and both are listed', {
      one: one.endsWith(join('Downloads', policy.pane.downloadsFolder, 'report.pdf')), two: two.endsWith('report (1).pdf'), rows: rows?.slice(0, 2), revealed: r.shown.at(-1) === two,
    }, { one: true, two: true, rows: ['report (1).pdf', 'report.pdf'], revealed: true });

    // Two downloads of the same name at once, and a file another program drops in between: never the same path.
    {
      const x = r.session.startDownload('data.csv', page.webContents);
      const y = r.session.startDownload('data.csv', page.webContents);
      const dir = x.path.slice(0, x.path.length - 'data.csv'.length);
      writeFileSync(`${dir}data (2).csv`, 'someone else');
      const z = r.session.startDownload('data.csv', page.webContents);
      x.finish((p) => writeFileSync(p, 'x'));
      y.finish((p) => writeFileSync(p, 'y'));
      z.finish((p) => writeFileSync(p, 'z'));
      check('concurrent downloads and a file made in between never share a path', [x.path, y.path, z.path].map((p) => p.slice(dir.length)), ['data.csv', 'data (1).csv', 'data (3).csv']);
    }

    // History and Copy Address.
    const history = item(menu, 'History')?.submenu?.map((m) => m.label) ?? [];
    check('history lists the person\'s pages, newest first (not the agent\'s)', { top: history[0], hasAgent: history.some((h) => String(h).includes('shop.example')) }, { top: 'Page', hasAgent: false });
    const before = personPages(r).length;
    item(menu, 'History')!.submenu![0]!.click?.();
    check('a history row reopens the page in a new tab', { tabs: personPages(r).length - before, url: personPages(r).at(-1)!.webContents.loads[0] }, { tabs: 1, url: 'https://news.example/later' });
    item(menu, 'Copy Address')?.click?.();
    check('Copy Address', r.clipboard.at(-1), 'https://news.example/later');

    // ⌘N: a real new browser window each time (docked or popped out) — its own toolbar and tab, the same sign-in jar.
    const n = rig(join(ctx.universeRoot, 'home-window'));
    n.pane.show(false);
    n.pane.popOut();
    const viewsBefore = n.views.length;
    n.views[1]!.webContents.press({ key: 'n', ...mod });
    const win2 = n.windows[1]!;
    const secondViews = n.views.slice(viewsBefore);
    // ⌘N inside the new window opens a third.
    secondViews[1]!.webContents.press({ key: 'n', ...mod });
    const third = n.windows[2]!;
    const stateN = await n.pane.agentAction('state', {});
    check('⌘N opens a new browser window each time (own toolbar + tab, same jar)', {
      windows: n.windows.length, extra: n.pane.windowCount(), secondHasToolbarAndPage: win2.contentView.children.length >= 2,
      samePartition: secondViews[1]!.webContents.session.partition === n.views[1]!.webContents.session.partition, firstStillOut: n.pane.isPoppedOut(), personTabsOfFirst: stateN.personTabs,
    }, { windows: 3, extra: 2, secondHasToolbarAndPage: true, samePartition: true, firstStillOut: true, personTabsOfFirst: 1 });
    win2.close();
    check('closing a ⌘N window closes its tabs only', { closed: secondViews[1]!.webContents.isDestroyed(), extra: n.pane.windowCount(), first: n.views[1]!.webContents.closed, thirdOpen: !third.isDestroyed() },
      { closed: true, extra: 1, first: false, thirdOpen: true });

    // The last tab closes the browser.
    const last = rig(join(ctx.universeRoot, 'home-last'));
    last.pane.show(false);
    last.views[1]!.webContents.press({ key: 'w', ...mod });
    check('⌘W on the last tab closes the browser', { open: last.pane.isOpen(), hostClosed: last.hostCalls.at(-1) }, { open: false, hostClosed: false });

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
