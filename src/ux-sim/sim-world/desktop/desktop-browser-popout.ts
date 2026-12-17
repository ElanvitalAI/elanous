// ELANOUS-BROWSER-POPOUT (대표 12-06 12:0x «팝아웃 독립 브라우저 · 단축키로도») — sim scene over the REAL BrowserPane with fake
// Electron devices (views that really move between containers, a BaseWindow that really closes, a cookie jar per partition).
// Done-when: Pop out moves the SAME page view (same partition → the sign-in cookie is still there) into its own window.
// Done-when: Popping out while the agent drives keeps the frame, the banner and the agent's actions working.
// Done-when: Closing the window (or Dock back / the toolbar ✕) puts the page back in the right panel and remembers the bounds.
// Done-when: A remembered position on a display that is gone reopens centred on the primary display.
// Done-when: A second pop-out request focuses the one window (no second window) · no BaseWindow = stays docked with a note.
// Done-when: The browser keymap has no conflicts with the other menus or the terminal's plain Ctrl keys.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BROWSER_SHORTCUTS, keymapProblems, shortcutsListText } from '../../../../apps/desktop/src/browser-keymap.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario } from '../types.js';
import { jars, lastToolbarState, rig, toolbarOf, type Rect } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-POPOUT',
  title: 'Built-in browser pops out into its own window — same session, agent keeps driving, closes back into the panel',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const policy = desktopBrowserPolicy();
    jars.clear();

    // 1 · popout keeps cookies: the person signs in, pops out — the same view, the same partition jar.
    {
      const home = join(ctx.universeRoot, 'home-1');
      const r = rig(home);
      r.pane.openForPerson('https://mail.example/');
      const page = r.views[1]!;
      page.webContents.session.cookies.set('mail.example:SID', 'signed-in');
      const popped = r.pane.popOut();
      const w = r.windows[0]!;
      check('popout moves the same page into its own window', {
        popped, windows: r.windows.length, pageInPopout: page.parent === w.contentView, toolbarInPopout: toolbarOf(r).parent === w.contentView,
        mainHasPage: r.mainRoot.children.includes(page), isOpenInPanel: r.pane.isOpen(), poppedOut: r.pane.isPoppedOut(),
        lastHost: r.hostCalls.at(-1), loads: page.webContents.loads, title: w.title,
      }, {
        popped: true, windows: 1, pageInPopout: true, toolbarInPopout: true, mainHasPage: false, isOpenInPanel: false, poppedOut: true,
        lastHost: false, loads: ['https://mail.example/'], title: 'Inbox — Elanous Browser',
      });
      check('popout keeps the sign-in (same partition, same cookie jar)', {
        partition: page.webContents.session.partition, cookie: page.webContents.session.cookies.get('mail.example:SID'),
      }, { partition: policy.pane.partition, cookie: 'signed-in' });
      check('toolbar shows Dock back', lastToolbarState(r, 'poppedOut'), true);
      // In the window the tab strip row shows under the toolbar (ELANOUS-BROWSER-CHROME).
      const bar = policy.pane.toolbarHeightPx + policy.chrome.tabStripHeightPx;
      check('page fills the window under the toolbar and the tab strip', page.bounds, { x: 0, y: bar, width: w.bounds.width, height: w.bounds.height - 28 - bar });

      // 3 · closing the window docks back — the page survives (it left the window before it was destroyed).
      w.bounds = { x: 120, y: 90, width: 1000, height: 700 };
      w.close();
      check('closing the window docks back into the panel', {
        destroyedPage: page.webContents.isDestroyed(), pageInMain: page.parent === r.mainRoot, toolbarInMain: toolbarOf(r).parent === r.mainRoot,
        isOpen: r.pane.isOpen(), poppedOut: r.pane.isPoppedOut(), lastHost: r.hostCalls.at(-1), sameUrl: page.webContents.getURL(),
      }, { destroyedPage: false, pageInMain: true, toolbarInMain: true, isOpen: true, poppedOut: false, lastHost: true, sameUrl: 'https://mail.example/' });
      const saved = JSON.parse(readFileSync(join(home, '.elanous', 'desktop', policy.popout.stateFile), 'utf8')) as { bounds: Rect };
      check('the window size and place are remembered', saved.bounds, { x: 120, y: 90, width: 1000, height: 700 });
      r.pane.popOut();
      check('the next pop-out reopens where it was', r.windows[1]!.getBounds(), { x: 120, y: 90, width: 1000, height: 700 });
      // Dock back from the toolbar, then ✕ from the toolbar in the window (= dock back too).
      toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://dock');
      check('toolbar Dock back', { poppedOut: r.pane.isPoppedOut(), windowClosed: r.windows[1]!.isDestroyed(), pageInMain: page.parent === r.mainRoot }, { poppedOut: false, windowClosed: true, pageInMain: true });
      r.pane.togglePopout();
      toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://close');
      check('toolbar ✕ in the window docks back (does not close the browser)', { poppedOut: r.pane.isPoppedOut(), isOpen: r.pane.isOpen(), windowClosed: r.windows[2]!.isDestroyed() }, { poppedOut: false, isOpen: true, windowClosed: true });
    }

    // 2 · popout while the agent drives: frame, banner and the agent's next actions keep working in the window.
    {
      const r = rig(join(ctx.universeRoot, 'home-2'));
      r.pane.show(false);
      await r.pane.agentAction('open', { url: 'https://shop.example/' });
      const agentPage = r.views[2]!;
      r.pane.popOut();
      const w = r.windows[0]!;
      const snap = await r.pane.agentAction('snapshot', {});
      const state = await r.pane.agentAction('state', {});
      const f = policy.spaces.framePx;
      check('agent keeps driving in the popped-out window', {
        agentPageInPopout: agentPage.parent === w.contentView, frame: w.contentView.background,
        // Under the toolbar: the tab strip and, while the agent has a tab, the agent-tab thumbnail row — then the frame.
        inset: agentPage.bounds?.x === f && agentPage.bounds?.y === policy.pane.toolbarHeightPx + policy.chrome.tabStripHeightPx + policy.spaces.thumbnailHeightPx + f,
        banner: String(lastToolbarState(r, 'banner')).startsWith('Agent driving'), snapshot: snap.snapshot, open: state.open, poppedOut: state.poppedOut,
        sameTabLoads: agentPage.webContents.loads,
      }, {
        agentPageInPopout: true, frame: policy.spaces.agentFrameColor, inset: true, banner: true, snapshot: 'heading "Inbox"', open: true, poppedOut: true,
        sameTabLoads: ['https://shop.example/'],
      });
      // The agent opens a page while popped out: the window stays, the panel is not asked to open.
      const hostBefore = r.hostCalls.length;
      await r.pane.agentAction('open', { url: 'https://shop.example/cart' });
      check('agent open while popped out stays in the window', { poppedOut: r.pane.isPoppedOut(), hostCalls: r.hostCalls.length - hostBefore, inPopout: agentPage.parent === w.contentView }, { poppedOut: true, hostCalls: 0, inPopout: true });
    }

    // 4 · off-screen: the remembered monitor is gone → centred on the primary display.
    {
      const home = join(ctx.universeRoot, 'home-4');
      mkdirSync(join(home, '.elanous', 'desktop'), { recursive: true });
      writeFileSync(join(home, '.elanous', 'desktop', policy.popout.stateFile), JSON.stringify({ bounds: { x: 3200, y: 200, width: 900, height: 600 } }));
      const r = rig(home, { displays: [{ x: 0, y: 25, width: 1440, height: 875 }] });
      r.pane.popOut();
      check('off-screen position reopens on the primary display', r.windows[0]!.getBounds(), { x: 270, y: 163, width: 900, height: 600 });
    }

    // 5 · two pop-out requests: one window, focused again.
    {
      const r = rig(join(ctx.universeRoot, 'home-5'));
      r.pane.popOut();
      r.pane.popOut();
      check('second pop-out focuses the one window', { windows: r.windows.length, focused: r.windows[0]!.focused }, { windows: 1, focused: 1 });
      r.pane.show(false);
      check('Show Browser (⇧⌘B) while popped out docks back', { poppedOut: r.pane.isPoppedOut(), isOpen: r.pane.isOpen() }, { poppedOut: false, isOpen: true });
    }

    // No BaseWindow in this runtime: stays docked and says so.
    {
      const r = rig(join(ctx.universeRoot, 'home-6'), { baseWindow: false });
      r.pane.show(false);
      const popped = r.pane.popOut();
      check('no window support → stays docked with a note', { popped, poppedOut: r.pane.isPoppedOut(), note: lastToolbarState(r, 'note'), canPopOut: lastToolbarState(r, 'canPopOut') },
        { popped: false, poppedOut: false, note: 'This version cannot pop the browser out', canPopOut: false });
    }

    // 6 · shortcut conflicts with the other menus and the terminal (eln/els ctrl+b · shell ctrl keys on Windows).
    check('browser keymap has no conflicts', keymapProblems(BROWSER_SHORTCUTS), []);
    check('a plain Ctrl app key or a taken key is caught', keymapProblems([
      { id: 'popout', accelerator: 'CmdOrCtrl+T', label: 'New Tab', scope: 'app' },
      { id: 'toggle', accelerator: 'CmdOrCtrl+Shift+W', label: 'Work', scope: 'app' },
    ]).length, 2);
    check('in-app shortcuts list names the pop-out key', shortcutsListText('darwin').includes('⇧⌘O\tPop Out or Dock Browser'), true);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
