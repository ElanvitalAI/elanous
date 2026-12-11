// Done when: with the browser open, a 1440 × 860 window (mba 12-06: the app was 659 px → the page folded into its phone
// layout — no sidebar, no project sessions, a bottom tab bar) gives the app view at least the page's desktop breakpoint.
// Done when: a 1200 window, and the side divider dragged far left / far right through RightPanel's divider events, keep the
//            app ≥ the breakpoint and the panel ≥ its minimum.
// Done when: a narrow window (1000 · 900 · 600) shares the width by the ratio — both sides > 0, nothing lost.
// Scope: RightPanel is driven with fake Electron objects (no display); the app's bounds are the ones RightPanel sets.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkRenderedLayout, defaultProjectPanels, panelsGeometry, panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import type { SimWorldScenario } from '../types.js';

// The page's desktop breakpoint: apps/pwa components/shell/AppShell.tsx shows the sidebar from Tailwind `md` (768 px).
const PAGE_DESKTOP_BREAKPOINT_PX = 768;

type Listener = (...args: any[]) => void;
class FakeContents {
  readonly listeners = new Map<string, Listener[]>();
  readonly loaded: string[] = [];
  on(event: string, listener: Listener): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
  emit(event: string, ...args: unknown[]): void { for (const listener of this.listeners.get(event) ?? []) listener(...args); }
  async loadFile(path: string, opts?: { query?: Record<string, string> }): Promise<void> { this.loaded.push(`${path}?${new URLSearchParams(opts?.query ?? {}).toString()}`); }
  async loadURL(): Promise<void> {}
  async executeJavaScript(): Promise<unknown> { return undefined; }
  setWindowOpenHandler(): void {}
  isDestroyed(): boolean { return false; }
}
class FakeView {
  static all: FakeView[] = [];
  readonly webContents = new FakeContents();
  constructor() { FakeView.all.push(this); }
  setBounds(): void {}
  setBackgroundColor(): void {}
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The app's width after the browser opens — and, with `dragTo`, after the side divider is dragged (start → move → end, as
 *  panel-divider.html reports it on its console) by `dragTo` px from where the edge was. */
async function appWidthWithBrowser(root: string, size: [number, number], dragTo?: number): Promise<number> {
  let appWidth = -1;
  FakeView.all = [];
  const electron = { WebContentsView: FakeView, shell: { showItemInFolder: () => undefined, openPath: async () => '' } } as unknown as RightPanelElectron;
  const win: RightPanelWindow = { contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentSize: () => size, on: () => undefined, isDestroyed: () => false };
  let open = false;
  const browser: RightPanelBrowser = { isOpen: () => open, show: () => { open = true; }, hide: () => { open = false; }, attachHost: () => undefined, layout: () => undefined };
  const stateDir = join(root, `state-${size[0]}`);
  mkdirSync(stateDir, { recursive: true });
  const panel = new RightPanel({
    electron, window: win, appView: { setBounds: (rect) => { appWidth = rect.width; } }, appPage: { executeJavaScript: async () => undefined },
    browser, stateDir, log: () => undefined, htmlDir: join(root, 'html'), workUrl: () => 'http://127.0.0.1:1/app/work/',
  });
  panel.command({ cmd: 'show', pane: 'browser' });
  await tick();
  if (dragTo !== undefined) {
    const divider = FakeView.all.find((view) => view.webContents.loaded.some((one) => one.includes('panel-divider.html') && one.includes('axis=v')));
    if (!divider) return -2;
    const say = (message: string) => divider.webContents.emit('console-message', { message });
    say('elanous-divider start 1000 0');
    say(`elanous-divider move ${1000 + dragTo} 0`);
    say(`elanous-divider end ${1000 + dragTo} 0`);
    await tick();
  }
  return appWidth;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-APP-KEEPS-DESKTOP-LAYOUT',
  title: 'Opening the browser or files never folds the app into the phone layout',
  async run(ctx) {
    const policy = panelsLayoutPolicy();
    const root = join(ctx.universeRoot, 'desktop-user-data');
    // Closed first — the usual state: the app owns the whole window (no panel views, no divider).
    const closed = panelsGeometry({ width: 1440, height: 860 }, defaultProjectPanels(policy), policy);
    const at1440 = await appWidthWithBrowser(root, [1440, 860]);
    const at1200 = await appWidthWithBrowser(root, [1200, 850]);
    // Through RightPanel's own divider path: drag the edge 2000 px left (far past the window), then 2000 px right.
    const draggedApp = await appWidthWithBrowser(root, [1440, 860], -2000);
    const draggedRightApp = await appWidthWithBrowser(root, [1440, 860], 2000);
    const narrow = [1000, 900, 600].map((width) => ({ width, app: 0 }));
    for (const row of narrow) row.app = await appWidthWithBrowser(root, [row.width, 800]);
    ctx.recorder.event('desktop.app-layout.widths', { at1440, at1200, draggedApp, draggedRightApp, narrow, minApp: policy.right.minAppWidthPx });
    const checks = [
      { ok: closed.mode === 'hidden' && closed.app.width === 1440, reason: `with the panel closed the app is ${closed.app.width} px of a 1440 window` },
      { ok: policy.right.widthRatio <= 0.35 && at1440 >= 1440 * 0.6, reason: `the panel opens wider than an aside: app ${at1440} px of 1440 (ratio ${policy.right.widthRatio})` },
      { ok: policy.right.minAppWidthPx >= PAGE_DESKTOP_BREAKPOINT_PX, reason: `min_app_width_px ${policy.right.minAppWidthPx} is below the page's desktop breakpoint ${PAGE_DESKTOP_BREAKPOINT_PX}` },
      { ok: checkRenderedLayout({ visible: ['app'], hidden: [], minWidth: { app: PAGE_DESKTOP_BREAKPOINT_PX } }, { app: { visible: at1440 > 0, width: at1440 } }).length === 0, reason: `a 1440 window with the browser open leaves the app ${at1440} px — the page folds into its phone layout` },
      { ok: at1200 >= PAGE_DESKTOP_BREAKPOINT_PX, reason: `a 1200 window with the browser open leaves the app ${at1200} px` },
      { ok: draggedApp < at1440 && draggedRightApp > at1440, reason: `the divider events did not move the edge (before ${at1440} px · dragged left ${draggedApp} · right ${draggedRightApp})` },
      { ok: draggedApp >= PAGE_DESKTOP_BREAKPOINT_PX && draggedRightApp >= PAGE_DESKTOP_BREAKPOINT_PX && draggedRightApp <= 1440 - policy.right.minWidthPx,
        reason: `dragging the divider (RightPanel divider events) left the app ${draggedApp} px (far left) / ${draggedRightApp} px (far right)` },
      { ok: narrow.every((row) => row.app > 0 && row.app < row.width), reason: `a narrow window loses a side: ${JSON.stringify(narrow)}` },
    ];
    for (const check of checks) ctx.recorder.event('desktop.app-layout.check', check);
    const failure = checks.find((check) => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
