import { join } from 'node:path';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { SimWorldScenario } from '../types.js';
import { FakeContainer, lastToolbarState, rig, toolbarOf } from './fake-desktop-browser.js';

export const simWorldScenarios = [{
  id: 'BROWSER-PLACEMENT-ADAPTERS',
  title: 'The live browser session moves between the side pane and pop-out',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const { searchUrl } = desktopBrowserPolicy().pane;
    const r = rig(join(ctx.universeRoot, 'round-trip'));
    r.pane.openForPerson(searchUrl);
    const toolbar = toolbarOf(r);
    const page = r.views.find((view) => view !== toolbar && view.parent === r.mainRoot)!;
    const contents = page.webContents;
    const session = contents.session;
    const loads = [...contents.loads];
    let reloaded = false;
    contents.reload = () => { reloaded = true; };
    contents.text = 'unsaved input';
    const intact = () => page.webContents === contents && contents.session === session
      && contents.text === 'unsaved input' && !contents.isDestroyed() && !reloaded
      && contents.getURL() === searchUrl && JSON.stringify(contents.loads) === JSON.stringify(loads);
    const command = (name: string) =>
      toolbar.webContents.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${name}`);
    check('starts with the loaded page in the side pane', page.parent === r.mainRoot && loads.includes(searchUrl));
    command('popout');
    const win = r.windows.at(-1)!;
    check('pop-out owns the same page and toolbar with no load', page.parent === win.contentView
      && toolbar.parent === win.contentView && !r.mainRoot.children.includes(page) && !r.pane.isOpen() && intact());
    command('popout');
    check('repeat pop-out focuses the existing window', r.windows.every((window) => window === win) && win.focused > 0);
    win.close();
    check('native close returns the same live page to the side pane', page.parent === r.mainRoot
      && toolbar.parent === r.mainRoot && r.pane.isOpen() && intact());

    const unsupported = rig(join(ctx.universeRoot, 'unsupported'), { baseWindow: false });
    unsupported.pane.openForPerson(searchUrl);
    check('unsupported runtime still keeps the side pane and notice', !unsupported.pane.popOut()
      && unsupported.pane.isOpen() && lastToolbarState(unsupported, 'note') === 'This version cannot pop the browser out');

    const addChild = FakeContainer.prototype.addChildView;
    let rejected = false;
    FakeContainer.prototype.addChildView = function (view) {
      if (this !== r.mainRoot && view === toolbar) {
        rejected = true;
        throw new Error('synthetic native attachment failure');
      }
      addChild.call(this, view);
    };
    try {
      const popped = r.pane.popOut();
      check('failed mount returns false', !popped);
    } catch {
      check('failed mount returns false', false);
    } finally {
      FakeContainer.prototype.addChildView = addChild;
    }
    check('failed mount restores the live page and toolbar without leaking a window', rejected
      && page.parent === r.mainRoot && toolbar.parent === r.mainRoot && r.pane.isOpen()
      && r.windows.every((window) => window.isDestroyed()) && intact());
    command('popout');
    const dockWindow = r.windows.at(-1)!;
    const addToSide = r.mainRoot.addChildView;
    r.mainRoot.addChildView = function (view) {
      if (view === toolbar) throw new Error('synthetic side pane attachment failure');
      addToSide.call(this, view);
    };
    let closePrevented = false;
    try {
      dockWindow.emit('close', { preventDefault() { closePrevented = true; } });
    } catch {
      check('close handles a failed side pane attachment', false);
    } finally {
      r.mainRoot.addChildView = addToSide;
    }
    check('failed dock keeps the window and the same live page', closePrevented
      && page.parent === dockWindow.contentView && toolbar.parent === dockWindow.contentView
      && r.pane.isPoppedOut() && intact());
    dockWindow.close();
    check('dock can be retried after attachment recovers', dockWindow.isDestroyed()
      && page.parent === r.mainRoot && toolbar.parent === r.mainRoot && r.pane.isOpen() && intact());
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}] satisfies readonly SimWorldScenario[];
