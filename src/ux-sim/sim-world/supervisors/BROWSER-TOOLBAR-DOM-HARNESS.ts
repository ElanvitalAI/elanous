import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { toolbarTabs } from '../../../harness/browser-act-tabs.js';
import { lastToolbarState, mountToolbar, rig } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-TOOLBAR-DOM-HARNESS',
  title: 'An ignored address key and a tab dropped onto itself keep the pane state',
  async run(ctx) {
    const { homeUrl } = desktopBrowserPolicy().pane;
    const r = rig(ctx.universeRoot);
    r.pane.openForPerson(homeUrl);
    r.pane.newPersonTab(homeUrl, true);
    const toolbar = await mountToolbar(r);
    try {
      const snapshot = () => ({
        tabs: lastToolbarState(r, 'tabs'),
        loads: r.views.flatMap((view) => view.webContents.loads),
        menus: r.menus.length,
      });
      const before = snapshot();
      const { window: win } = toolbar;
      const address = win.document.querySelector<HTMLInputElement>('#addr')!;
      address.focus();
      address.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
      const accepted = toolbarTabs(win).drag(0, 0);
      toolbar.flushTimers();
      const after = snapshot();
      ctx.recorder.event('desktop.toolbar.edge', { accepted, before, after });
      if (!accepted || JSON.stringify(after) !== JSON.stringify(before)) {
        return { ok: false, diff: 'The self-drop must reach the drop handler and leave pane state intact' };
      }
      return { ok: true };
    } finally {
      toolbar.close();
    }
  },
}];
