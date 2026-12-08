// ELANOUS-BROWSER-WINDOW-MENUS (대표 12-06 13:5x «팝아웃 브라우저 창이 포커스되면 메뉴를 브라우저 중심으로») — sim scene over the REAL
// BrowserPane + BrowserMenuSwitcher with the fake desktop browser devices and a fake Electron Menu.
// Done-when: macOS — the pop-out's focus puts up File · Edit · View · History · Bookmarks · Window (shortcuts from the keymap); blur, Dock back and close put the Elanous menu back.
// Done-when: History / Bookmarks list the current rows and open them · File › Reopen Closed Tab brings the last closed tab back.
// Done-when: A ⌘N window shows the same menu; its Window › Dock Back closes only that window.
// Done-when: Windows — each browser window gets its own menu bar at once; the Elanous app menu is never swapped.
// Done-when: A menu that cannot be built leaves the Elanous menu in place.
import { join } from 'node:path';
import { BrowserMenuSwitcher, parseBrowserMenu, type MenuTemplateItem } from '../../../../apps/desktop/src/browser-menu.js';
import type { SimWorldScenario } from '../types.js';
import { rig, type FakeBaseWindow } from './fake-desktop-browser.js';

type Built = { template: MenuTemplateItem[] };
function fakeMenu() {
  const state = { app: 'ELANOUS' as unknown, restores: 0, throwOnBuild: false };
  const menu = {
    buildFromTemplate: (template: MenuTemplateItem[]): Built => { if (state.throwOnBuild) throw new Error('bad menu'); return { template }; },
    setApplicationMenu: (m: unknown) => { state.app = m; },
  };
  return { state, menu, restore: () => { state.restores += 1; state.app = 'ELANOUS'; } };
}
const labels = (m: unknown) => (m as Built | null)?.template?.map((x) => x.label) ?? m;
const item = (m: unknown, ...path: string[]): MenuTemplateItem | undefined => {
  let rows = (m as Built).template;
  let found: MenuTemplateItem | undefined;
  for (const p of path) { found = rows?.find((x) => x.label?.startsWith(p)); rows = found?.submenu ?? []; }
  return found;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-WINDOW-MENUS',
  title: 'A focused browser window shows the browser menu; the Elanous menu comes back on blur, dock and close',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const sections = parseBrowserMenu();

    // macOS.
    const mac = fakeMenu();
    const r = rig(join(ctx.universeRoot, 'home-mac'));
    r.pane.setMenuSwitcher(new BrowserMenuSwitcher({ platform: 'darwin', appName: 'Elanous', menu: mac.menu, restore: mac.restore, log: () => {}, sections }));
    r.pane.openForPerson('https://docs.example/');
    r.pane.popOut();
    const win = r.windows[0]! as FakeBaseWindow;
    check('popping out alone does not swap the menu (macOS waits for focus)', mac.state.app, 'ELANOUS');
    win.emit('focus');
    check('focus puts up the browser menu', labels(mac.state.app), ['Elanous', 'File', 'Edit', 'View', 'History', 'Bookmarks', 'Window']);
    check('shortcuts come from the browser keymap', {
      newTab: item(mac.state.app, 'File', 'New Tab')?.accelerator, close: item(mac.state.app, 'File', 'Close Tab')?.accelerator,
      find: item(mac.state.app, 'Edit', 'Find')?.accelerator, back: item(mac.state.app, 'History', 'Back')?.accelerator,
      bookmark: item(mac.state.app, 'Bookmarks', 'Bookmark This Page')?.accelerator, dock: item(mac.state.app, 'Window', 'Dock Back')?.accelerator,
      reopen: item(mac.state.app, 'File', 'Reopen Closed Tab')?.accelerator, quit: item(mac.state.app, 'Elanous', 'Quit')?.label,
    }, { newTab: 'CmdOrCtrl+T', close: 'CmdOrCtrl+W', find: 'CmdOrCtrl+F', back: 'CmdOrCtrl+[', bookmark: 'CmdOrCtrl+D', dock: 'CmdOrCtrl+Shift+O', reopen: 'CmdOrCtrl+Shift+T', quit: 'Quit Elanous' });
    win.emit('blur');
    check('blur (the Elanous window takes focus) puts the Elanous menu back', mac.state.app, 'ELANOUS');

    // Lists and actions from the menu.
    const page = r.views[1]!;
    page.webContents.press({ key: 'd', ...(process.platform === 'darwin' ? { meta: true } : { control: true }) });
    r.pane.newPersonTab('https://news.example/', true);
    win.emit('focus');
    const hist = item(mac.state.app, 'History')!.submenu!.filter((x) => x.label && !['Back', 'Forward'].includes(x.label)).map((x) => x.label);
    const books = item(mac.state.app, 'Bookmarks')!.submenu!.filter((x) => x.label && !x.label.startsWith('Bookmark This') && !x.label.startsWith('Show')).map((x) => x.label);
    check('History and Bookmarks list the current rows', { hist: hist.slice(0, 2), books }, { hist: ['Page', 'Page'], books: ['Page'] });
    item(mac.state.app, 'File', 'Close Tab')!.click!();
    item(mac.state.app, 'File', 'Reopen Closed Tab')!.click!();
    const reopened = r.views.at(-1)!.webContents.loads[0];
    check('File › Close Tab then Reopen Closed Tab brings it back', reopened, 'https://news.example/');
    // The current bookmark panel stays open when Show Bookmarks is selected again.
    item(mac.state.app, 'Bookmarks', 'Show Bookmarks')!.click!();
    check('Show Bookmarks opens the side tab on Bookmarks (never closes it)', r.pane['bookmarksOpen'], true);
    item(mac.state.app, 'Window', 'Dock Back')!.click!();
    check('Window › Dock Back docks and the Elanous menu returns', { poppedOut: r.pane.isPoppedOut(), menu: mac.state.app }, { poppedOut: false, menu: 'ELANOUS' });
    r.pane.popOut();
    const win2 = r.windows[1]! as FakeBaseWindow;
    win2.emit('focus');
    win2.close();
    check('closing the focused browser window puts the Elanous menu back', { menu: mac.state.app, poppedOut: r.pane.isPoppedOut() }, { menu: 'ELANOUS', poppedOut: false });

    // A ⌘N window: same menu; its Dock Back closes only that window.
    r.pane.popOut();
    r.pane.newWindow();
    const extra = r.windows.at(-1)! as FakeBaseWindow;
    extra.emit('focus');
    const extraMenu = labels(mac.state.app);
    item(mac.state.app, 'Window', 'Dock Back')!.click!();
    check('a ⌘N window shows the browser menu and Dock Back closes only it', { extraMenu, closed: extra.isDestroyed(), popOutStays: r.pane.isPoppedOut(), menu: mac.state.app },
      { extraMenu: ['Elanous', 'File', 'Edit', 'View', 'History', 'Bookmarks', 'Window'], closed: true, popOutStays: true, menu: 'ELANOUS' });

    // Windows: per-window menu bars at once; the app menu is never swapped.
    const w = fakeMenu();
    const rw = rig(join(ctx.universeRoot, 'home-win'));
    rw.pane.setMenuSwitcher(new BrowserMenuSwitcher({ platform: 'win32', appName: 'Elanous', menu: w.menu, restore: w.restore, log: () => {}, sections }));
    rw.pane.show(false);
    rw.pane.popOut();
    const ww = rw.windows[0]! as FakeBaseWindow;
    ww.emit('focus');
    ww.emit('blur');
    check('Windows: the browser window has its own menu bar; the app menu is untouched', { own: labels(ww.menu), app: w.state.app, restores: w.state.restores },
      { own: ['File', 'Edit', 'View', 'History', 'Bookmarks', 'Window'], app: 'ELANOUS', restores: 0 });

    // A menu that cannot be built leaves the Elanous menu up.
    const bad = fakeMenu();
    bad.state.throwOnBuild = true;
    const rb = rig(join(ctx.universeRoot, 'home-bad'));
    rb.pane.setMenuSwitcher(new BrowserMenuSwitcher({ platform: 'darwin', appName: 'Elanous', menu: bad.menu, restore: bad.restore, log: () => {}, sections }));
    rb.pane.show(false);
    rb.pane.popOut();
    (rb.windows[0]! as FakeBaseWindow).emit('focus');
    check('a menu that cannot be built leaves the Elanous menu', bad.state.app, 'ELANOUS');
    let parseError = '';
    try { parseBrowserMenu({ browser_menu: [{ label: 'File', items: [{ action: 'no-such', label: 'X' }] }] }); } catch (err) { parseError = String(err); }
    check('a tree naming an unknown action is refused at load', parseError.includes('not in the browser keymap'), true);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
