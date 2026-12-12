// DESKTOP-IMMUNE-LAYOUT-ANTIGENS — the real RightPanel layout runs; only the outer Electron views, the window, the browser
// pane and the renderer answers are stand-ins. Each antigen is injected at that outer edge (a native view lands outside the
// content · the app view lands narrower than its minimum · the renderer shows hidden regions while the browser fills the
// desktop); the scene then checks the panel's own first aid, the native bounds after it, and the immune case ledger.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Rect } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import type { BrowserPaneHost } from '../../../../apps/desktop/src/browser-pane-types.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { SimWorldScenario } from '../types.js';

type Skew = ((rect: Rect) => Rect) | null;
interface Renderer { browserFull: boolean; exposedRegions: string[] }

/** An Electron view: getBounds answers where the view really landed. An armed skew bends the next `times` placements. */
class SimView {
  loaded = '';
  rect: Rect | null = null;
  skew: Skew = null;
  times = 0;
  readonly webContents = {
    on: () => this.webContents,
    loadFile: async (path: string) => { this.loaded = path; },
    loadURL: async (url: string) => { this.loaded = url; },
    executeJavaScript: async () => undefined,
    setWindowOpenHandler: () => undefined,
    isDestroyed: () => false,
  };
  land(rect: Rect): void {
    this.rect = this.skew && this.times > 0 ? this.skew(rect) : { ...rect };
    if (this.times > 0) this.times--;
  }
  setBounds(rect: Rect): void { this.land(rect); }
  getBounds(): Rect { return this.rect ?? { x: 0, y: 0, width: 0, height: 0 }; }
  setBackgroundColor(): void {}
}

function rig(root: string, size: { width: number; height: number }) {
  mkdirSync(root, { recursive: true });
  const views: SimView[] = [];
  const app = new SimView();
  const browserView = new SimView();
  let host: BrowserPaneHost | null = null;
  let open = false;
  let resize: (() => void) | null = null;
  // The renderer answers in order; the last answer stays (a page that settled — or did not).
  let answers: Renderer[] = [{ browserFull: false, exposedRegions: [] }];
  const logs: string[] = [];
  const browser: RightPanelBrowser = {
    isOpen: () => open, show: () => { open = true; host?.browserChanged(true); }, hide: () => { open = false; host?.browserChanged(false); },
    attachHost: (h) => { host = h; }, hasPage: () => true,
    layout: () => { const rect = open ? host?.browserRect() ?? null : null; if (rect) browserView.land(rect); else browserView.rect = null; },
    nativeBounds: () => browserView.rect,
  };
  const panel = new RightPanel({
    electron: {
      WebContentsView: class extends SimView { constructor() { super(); views.push(this); } },
      shell: { showItemInFolder: () => undefined, openPath: async () => '' },
    } as unknown as RightPanelElectron,
    window: {
      contentView: { addChildView: () => undefined, removeChildView: () => undefined },
      getContentSize: () => [size.width, size.height], on: (_: string, listener: () => void) => { resize = listener; }, isDestroyed: () => false,
    } as unknown as RightPanelWindow,
    appView: app,
    appPage: {
      executeJavaScript: async (code: string) => {
        if (!code.includes('exposedRegions')) return undefined;
        const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
        return { browserFull: answer.browserFull, exposedRegions: [...answer.exposedRegions] };
      },
    },
    browser, stateDir: root, htmlDir: root, immuneConfigDir: root, log: (line) => logs.push(line),
  });
  return {
    panel, app, browserView, logs,
    files: () => views.find(view => view.loaded.endsWith('files-pane.html')) ?? null,
    renderer: (next: Renderer[]) => { answers = next; },
    relayout: async () => { resize!(); await panel.immuneSettled(); },
    cases: () => readCases(root, 'immune-desktop'),
    restores: () => logs.filter(line => line.startsWith('[desktop] immune restore-layout-defaults')).length,
  };
}

const inside = (rect: Rect | null, size: { width: number; height: number }) =>
  !rect || (rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= size.width && rect.y + rect.height <= size.height);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESKTOP-IMMUNE-LAYOUT-ANTIGENS',
  title: 'Layout vaccine detects three injected antigens on the real RightPanel and verifies first aid under Treg',
  async run(ctx) {
    const layout = panelsLayoutPolicy();
    const minimum = { app: layout.right.minAppWidthPx, panel: layout.right.minWidthPx };
    const size = { width: minimum.app + minimum.panel + 1 + Math.floor(ctx.random() * minimum.panel), height: layout.right.minSplitWindowHeightPx };
    const cellRect = { x: 40, y: 40, width: Math.floor(minimum.app / 2), height: Math.floor(size.height / 2) };
    const problems: string[] = [];
    const base = join(ctx.universeRoot, 'config', 'desktop-immune');
    const check = (target: string, r: ReturnType<typeof rig>, antigen: string, outcome: 'resolved' | 'acting', extra: boolean) => {
      const row = r.cases().find(c => c.subject === `desktop.${antigen}`);
      ctx.recorder.event('desktop.immune', { target, antigen, state: row?.state, outcome: row?.meta.outcome, restores: r.restores() });
      const ok = row?.state === outcome && row.history.some(h => h.state === 'acting') &&
        (outcome === 'resolved' ? row.meta.outcome === 'success' : row.meta.outcome === 'failure') && extra;
      if (!ok) problems.push(target);
    };

    // ① panel-overflow — the files cell view lands one pixel past the right edge; the browser cell view lands below the bottom.
    for (const cell of ['files', 'browser'] as const) {
      const r = rig(join(base, `overflow-${cell}`), size);
      r.panel.appConsole('elanous-cells hello');
      r.panel.appConsole(`elanous-cells open ${cell}`);
      r.panel.appConsole(`elanous-cells rects ${JSON.stringify({ [cell]: cellRect })}`);
      await r.panel.immuneSettled();
      const view = cell === 'files' ? r.files() : r.browserView;
      if (!view || r.cases().length) { problems.push(`overflow-${cell}:setup`); continue; }
      view.skew = rect => cell === 'files' ? { ...rect, x: size.width - rect.width + 1 } : { ...rect, y: size.height - rect.height + 1 };
      view.times = 1;
      await r.relayout();
      check(`overflow-${cell}`, r, 'layout.panel-overflow', 'resolved', r.restores() === 1 && inside(view.rect, size) && !!view.rect);
    }

    // ② app-too-small — the app view lands narrower than its documented minimum in a window that fits both panes.
    {
      const r = rig(join(base, 'narrow-app'), size);
      r.panel.appConsole('elanous-cells hello');
      await r.panel.immuneSettled();
      r.app.skew = rect => ({ ...rect, width: minimum.app - 1 });
      r.app.times = 1;
      await r.relayout();
      check('narrow-app', r, 'layout.app-too-small', 'resolved', r.restores() === 1 && (r.app.rect?.width ?? 0) >= minimum.app);
    }

    // ③ mode-mixed — the browser fills the desktop while the side Files panel and the knowledge region still show. The
    //    page settles after the repair: the readback is a fresh renderer measurement, so the case closes.
    {
      const r = rig(join(base, 'mode'), size);
      r.panel.appConsole('elanous-cells hello');
      r.panel.command({ cmd: 'show', pane: 'files' });
      await r.panel.immuneSettled();
      r.renderer([{ browserFull: true, exposedRegions: ['knowledge'] }, { browserFull: true, exposedRegions: [] }]);
      await r.relayout();
      check('mode', r, 'layout.mode-mixed', 'resolved', r.restores() === 1);
    }

    // ④ healthy samples — a normal layout and a legitimately narrow window (it cannot fit both panes) open no case.
    for (const [target, width] of [['normal', size.width], ['narrow-window', minimum.app]] as const) {
      const r = rig(join(base, target), { width, height: size.height });
      r.panel.appConsole('elanous-cells hello');
      r.panel.command({ cmd: 'show', pane: 'files' });
      await r.panel.immuneSettled();
      await r.relayout();
      ctx.recorder.event('desktop.immune', { target, cases: r.cases().length, restores: r.restores() });
      if (r.cases().length || r.restores()) problems.push(target);
    }

    // ⑤ storm — the renderer keeps the region exposed: one treatment, a failure receipt, Treg's antigen-recreated signal,
    //    and the next patrol does not treat again (the case stays open for desktop-debug).
    {
      const r = rig(join(base, 'repeat'), size);
      r.panel.appConsole('elanous-cells hello');
      await r.panel.immuneSettled();
      r.renderer([{ browserFull: true, exposedRegions: ['knowledge'] }]);
      await r.relayout();
      await r.relayout();
      const row = r.cases().find(c => c.subject === 'desktop.layout.mode-mixed');
      check('repeat', r, 'layout.mode-mixed', 'acting',
        r.restores() === 1 && (row?.meta.signal as { reason?: string } | undefined)?.reason === 'antigen-recreated');
    }
    return problems.length ? { ok: false, reason: 'desktop-layout-immune', diff: problems.join(', ') } : { ok: true };
  },
}];
