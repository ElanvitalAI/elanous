// Real BrowserPane, fake Electron devices: this is not a live Electron measurement.
import type { SimWorldScenario } from '../types.js';
import { rig, lastToolbarState } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-TASK-MANAGER',
  title: 'Browser task manager measures and ends a person tab',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const r = rig(ctx.universeRoot);
    r.pane.openForPerson('https://one.example/');
    r.pane.newPersonTab('https://two.example/', true);
    const tabs = (r.pane as any).livePersonTabs();
    tabs[0].view.webContents.getOSProcessId = () => 77;
    tabs[1].view.webContents.getOSProcessId = () => 77;
    (r.pane as any).electron.app = { getAppMetrics: () => [{ pid: 77, memory: { workingSetSize: 1048576 }, cpu: { percentCPUUsage: 81 } }] };
    (r.pane as any).pushTabs();
    check('tab strip policy limit dots', (lastToolbarState(r, 'tabs') as Array<{overLimit: boolean}>).map(t => t.overLimit), [true, true]);
    const rows = r.pane.taskManagerRows();
    check('actual tab rows', rows.length, 2);
    check('shared renderer measurement', rows.map(row => row.label), ['🔴 Page (shared process) — 1024 MB · 81.0% CPU', '🔴 Page (shared process) — 1024 MB · 81.0% CPU']);
    rows[0]?.submenu?.[0]?.click?.();
    check('end closes the selected tab', (r.pane as any).livePersonTabs().length, 1);
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}];
