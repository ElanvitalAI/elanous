// Done when: the shipped desktop-panels-layout.yaml resolves browser ⊕ files ⊕ work open to tabs with three tabs, and work alone to the Work pane.
// Done when: a Work view console line «elanous-work-badge 2» puts badge 2 on the strip's Work tab.
// Done when: reveal of a registered artifact's path calls showItemInFolder with that path, and open of a .sh file is refused → revealed.
// Scope: RightPanel is driven with fake Electron objects (no display); the Work page itself is not rendered.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolvePanelMode, panelsLayoutPolicy } from '../../../../apps/desktop/src/panels-layout.js';
import { RightPanel, type RightPanelBrowser, type RightPanelElectron, type RightPanelWindow } from '../../../../apps/desktop/src/right-panel.js';
import { workPageUrl } from '../../../../apps/desktop/src/work-pane-model.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import type { SimWorldScenario } from '../types.js';

type Listener = (...args: any[]) => void;

class FakeContents {
  readonly listeners = new Map<string, Listener[]>();
  readonly loaded: string[] = [];
  readonly scripts: string[] = [];
  on(event: string, listener: Listener): this { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); return this; }
  emit(event: string, ...args: unknown[]): void { for (const listener of this.listeners.get(event) ?? []) listener(...args); }
  async loadFile(path: string): Promise<void> { this.loaded.push(`file:${path}`); }
  async loadURL(url: string): Promise<void> { this.loaded.push(url); }
  async executeJavaScript(code: string): Promise<unknown> { this.scripts.push(code); return undefined; }
  setWindowOpenHandler(): void {}
  isDestroyed(): boolean { return false; }
}

class FakeView {
  static all: FakeView[] = [];
  readonly webContents = new FakeContents();
  bounds: unknown = null;
  constructor() { FakeView.all.push(this); }
  setBounds(bounds: unknown): void { this.bounds = bounds; }
  setBackgroundColor(): void {}
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-WORK-RIGHT-TAB',
  title: 'Work is the right panel\'s third tab: layout, badge and artifact actions',
  async run(ctx) {
    FakeView.all = [];
    const policy = panelsLayoutPolicy();
    // (a) the shipped rows.
    const three = resolvePanelMode(policy.rows, { browser: true, files: true, work: true, layout: 'split', short: false });
    const alone = resolvePanelMode(policy.rows, { browser: false, files: false, work: true, layout: 'tabs', short: false });

    const revealed: string[] = [];
    const opened: string[] = [];
    const logs: string[] = [];
    const electron = {
      WebContentsView: FakeView,
      shell: { showItemInFolder: (path: string) => { revealed.push(path); }, openPath: async (path: string) => { opened.push(path); return ''; } },
    } as unknown as RightPanelElectron;
    const win: RightPanelWindow = {
      contentView: { addChildView: () => undefined, removeChildView: () => undefined },
      getContentSize: () => [1200, 850],
      on: () => undefined,
      isDestroyed: () => false,
    };
    let browserOpen = false;
    const browser: RightPanelBrowser = {
      isOpen: () => browserOpen, show: () => { browserOpen = true; }, hide: () => { browserOpen = false; }, attachHost: () => undefined, layout: () => undefined,
    };
    const stateDir = join(ctx.universeRoot, 'desktop-user-data');
    mkdirSync(stateDir, { recursive: true });
    const workUrl = workPageUrl('http://127.0.0.1:7777', policy.work);
    const panel = new RightPanel({
      electron, window: win, appView: { setBounds: () => undefined }, appPage: { executeJavaScript: async () => undefined },
      browser, stateDir, log: (line) => logs.push(line), htmlDir: join(ctx.universeRoot, 'html'), workUrl: () => workUrl,
    });
    panel.command({ cmd: 'show', pane: 'browser' });
    panel.command({ cmd: 'show', pane: 'files' });
    panel.command({ cmd: 'toggle', pane: 'work' });
    await tick();
    const strip = FakeView.all.find((view) => view.webContents.loaded.some((one) => one.endsWith('right-panel-strip.html')));
    const lastStrip = (): Record<string, unknown> | null => {
      const code = [...(strip?.webContents.scripts ?? [])].reverse().find((one) => one.includes('__elnPanel.set('));
      const json = code ? code.slice(code.indexOf('set(') + 4, code.lastIndexOf(')')) : null;
      return json ? JSON.parse(json) as Record<string, unknown> : null;
    };
    const tabsState = lastStrip();
    const layoutOk = three.mode === 'tabs' && !three.split.enabled && alone.mode === 'work' &&
      tabsState?.mode === 'tabs' && tabsState.browser === true && tabsState.files === true && tabsState.work === true && tabsState.active === 'work';
    ctx.recorder.event('desktop.work.layout', { three, alone, strip: tabsState });

    // (b) the badge.
    const work = FakeView.all.find((view) => view.webContents.loaded.includes(workUrl ?? ''));
    work?.webContents.emit('console-message', { message: 'elanous-work-badge 2' });
    const badgeState = lastStrip();
    const badgeOk = workUrl === 'http://127.0.0.1:7777/app/work/?embed=desktop' && work !== undefined && badgeState?.workBadge === '2' && panel.currentWorkBadge() === 2;
    ctx.recorder.event('desktop.work.badge', { workUrl, strip: badgeState });

    // (c) the artifact actions: a registered artifact's own path, and a script that is never launched.
    const out = join(ctx.universeRoot, 'organ-run', 'out');
    mkdirSync(out, { recursive: true });
    const png = join(out, 'booth v2.png');
    const script = join(out, 'deploy.sh');
    writeFileSync(png, 'png');
    writeFileSync(script, '#!/bin/sh\n');
    const ledger = createArtifactsLedger(join(ctx.universeRoot, 'artifacts'), workCanvasPolicy());
    ledger.register([{ v: 1, type: 'artifact.registered', at: '2026-12-04T00:00:00.000Z', organ: 'kd', gen: 1, project: null, node: 'booth', dept: null,
      owner: 'elan-design', color: null, artifact: { id: 'out/booth v2.png', kind: 'image', title: 'Booth' }, file: png }]);
    const registered = ledger.list({ organ: 'kd' })[0]?.path ?? null;
    let prevented = 0;
    const navigate = (target: string) => work?.webContents.emit('will-navigate', { preventDefault: () => { prevented += 1; } }, target);
    navigate(`elanous-work://reveal?path=${encodeURIComponent(registered ?? '')}`);
    await tick();
    navigate(`elanous-work://open?path=${encodeURIComponent(script)}`);
    await tick();
    const actionsOk = registered === png && prevented === 2 && revealed.length === 2 && revealed[0] === png && revealed[1] === script && opened.length === 0 &&
      logs.includes('[desktop] work reveal ok') && logs.includes('[desktop] work open refused reason=ext-sh → reveal ok');
    ctx.recorder.event('desktop.work.actions', { registered, revealed, opened, logs: logs.filter((line) => line.startsWith('[desktop] work')) });

    const checks = [
      { ok: layoutOk, reason: 'browser, files and work open do not resolve to tabs with three tabs, or work alone is not the Work pane' },
      { ok: badgeOk, reason: 'the Work console badge line does not reach the strip' },
      { ok: actionsOk, reason: 'reveal of the registered artifact path or the refused open of a .sh file did not reach the shell as expected' },
    ];
    for (const check of checks) ctx.recorder.event('desktop.work.check', check);
    const failure = checks.find((check) => !check.ok);
    return failure ? { ok: false, reason: failure.reason, diff: failure.reason } : { ok: true };
  },
}];
