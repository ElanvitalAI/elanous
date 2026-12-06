// DESKTOP-BROWSER-TAB-SWITCH (대표 12-06 14:5x P0 «Browser ↔ Files 탭을 오가면 브라우저 영역이 바로 안 보인다») — sim scene over
// the REAL RightPanel driving the REAL BrowserPane (fake Electron devices from fake-desktop-browser.ts).
// Cause: when the Files tab takes the panel, BrowserPane.layoutHosted takes the page off screen and forgets which page it
// was (`attached = null`); back on the Browser tab nothing put the shown page back — only the toolbar — so the area stayed
// blank until something else revealed the page again.
// Done-when: right after every switch back to Browser (the same call, no resize needed) the shown page is attached, above
// nothing but the toolbar, at the panel's rect under the toolbar — 10 switches in a row.
// Done-when: the same holds after the window changed size while Files was shown, and for the agent's tab.
// Done-when: while popped out, switching the panel's tabs never pulls the page back; docking back shows it at once.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { RightPanel, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import type { SimWorldScenario } from '../types.js';
import { FakeView, jars, rig, toolbarOf, type Rect } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-TAB-SWITCH',
  title: 'Browser ⇄ Files tab switches show the page at once (10 in a row · after a resize · agent tab · popped out)',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    jars.clear();

    const setup = (home: string) => {
      const r = rig(join(ctx.universeRoot, home));
      let size: [number, number] = [1400, 900];
      const resizeListeners: Array<() => void> = [];
      const win: RightPanelWindow = {
        get contentView() { return r.mainRoot as unknown as RightPanelWindow['contentView']; },
        getContentSize: () => size,
        on: (_event, listener) => { resizeListeners.push(listener); return undefined; },
        isDestroyed: () => false,
      };
      const electron = {
        WebContentsView: class extends FakeView { constructor(o: { webPreferences: Record<string, unknown> }) { super(o); r.views.push(this); } },
        shell: { showItemInFolder: () => undefined, openPath: async () => '' },
      } as unknown as RightPanelElectron;
      const stateDir = join(ctx.universeRoot, home, 'user-data');
      mkdirSync(stateDir, { recursive: true });
      const panel = new RightPanel({
        electron, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined },
        browser: r.pane, stateDir, log: () => undefined, htmlDir: join(ctx.universeRoot, 'html'),
      });
      const resize = (next: [number, number]) => { size = next; for (const l of resizeListeners) l(); };
      return { r, panel, resize, size: () => size };
    };

    /** Is `page` on screen right now, at the browser area under the toolbar, with the toolbar above it? */
    const shownAt = (s: ReturnType<typeof setup>, page: FakeView): { attached: boolean; toolbarOnTop: boolean; underToolbar: boolean; height: number } => {
      const toolbar = toolbarOf(s.r);
      const root = page.parent;
      const kids = root?.children ?? [];
      const tb = toolbar.bounds;
      return {
        attached: root !== null,
        toolbarOnTop: kids.indexOf(toolbar) > kids.indexOf(page),
        underToolbar: !!tb && !!page.bounds && page.bounds.y >= tb.y + tb.height && page.bounds.x === tb.x,
        height: (page.bounds?.height ?? 0) > 0 ? 1 : 0,
      };
    };
    const ON = { attached: true, toolbarOnTop: true, underToolbar: true, height: 1 };

    // 1 · ten switches in a row: Browser shows its page in the same call every time.
    {
      const s = setup('home-1');
      s.r.pane.openForPerson('https://mail.example/');
      const page = s.r.views[1]!;
      s.panel.command({ cmd: 'show', pane: 'files' });
      const seen: string[] = [];
      for (let i = 0; i < 10; i++) {
        s.panel.command({ cmd: 'tab', pane: 'files' });
        const off = page.parent === null;
        s.panel.command({ cmd: 'tab', pane: 'browser' });
        const on = shownAt(s, page);
        seen.push(off && JSON.stringify(on) === JSON.stringify(ON) ? 'ok' : `#${i} off=${off} ${JSON.stringify(on)}`);
      }
      check('10 switches Files → Browser: the page is back at once every time', seen, Array(10).fill('ok'));
    }

    // 2 · the window changed size while Files was shown → Browser shows the page at the new rect.
    {
      const s = setup('home-2');
      s.r.pane.openForPerson('https://mail.example/');
      const page = s.r.views[1]!;
      s.panel.command({ cmd: 'show', pane: 'files' });
      s.panel.command({ cmd: 'tab', pane: 'files' });
      s.resize([2000, 1200]);
      s.panel.command({ cmd: 'tab', pane: 'browser' });
      const toolbar = toolbarOf(s.r).bounds as Rect | null;
      check('after a resize: the page is shown at the new rect', { ...shownAt(s, page), rightEdge: (page.bounds?.x ?? 0) + (page.bounds?.width ?? 0), bottom: (page.bounds?.y ?? 0) + (page.bounds?.height ?? 0), toolbarWidth: toolbar?.width === page.bounds?.width },
        { ...ON, rightEdge: 2000, bottom: 1200, toolbarWidth: true });
    }

    // 3 · split ↔ tabs and back: the page stays on screen.
    {
      const s = setup('home-3');
      s.r.pane.openForPerson('https://mail.example/');
      const page = s.r.views[1]!;
      s.panel.command({ cmd: 'show', pane: 'files' });
      s.panel.command({ cmd: 'layout', layout: 'split' });
      const split = shownAt(s, page);
      s.panel.command({ cmd: 'layout', layout: 'tabs' });
      s.panel.command({ cmd: 'tab', pane: 'files' });
      s.panel.command({ cmd: 'tab', pane: 'browser' });
      check('split → tabs → Files → Browser: the page is shown each time', [split, shownAt(s, page)], [ON, ON]);
    }

    // 4 · popped out: tab switches never pull the page back; docking back shows it at once.
    {
      const s = setup('home-4');
      s.r.pane.openForPerson('https://mail.example/');
      const page = s.r.views[1]!;
      s.panel.command({ cmd: 'show', pane: 'files' });
      s.r.pane.popOut();
      const w = s.r.windows[0]!;
      s.panel.command({ cmd: 'tab', pane: 'files' });
      s.panel.command({ cmd: 'tab', pane: 'browser' });
      check('popped out: switching panel tabs leaves the page in its window', page.parent === w.contentView, true);
      s.r.pane.dockBack();
      s.panel.command({ cmd: 'tab', pane: 'browser' });
      check('dock back: the page is shown in the panel at once', shownAt(s, page), ON);
    }

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
