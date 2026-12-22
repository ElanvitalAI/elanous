import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import type { Rect } from '../../../../apps/desktop/src/browser-pane-policy.js';
import type { BrowserPaneElectron, BrowserPaneWindow } from '../../../../apps/desktop/src/browser-pane-types.js';
import type { SimWorldScenario } from '../types.js';

const id = 'BROWSER-PANE-PARTS-EFFECT-PROOF';

class Container {
  children = new Set<Container>();
  bounds: Rect | null = null;
  addChildView(view: Container) { this.children.add(view); }
  removeChildView(view: Container) { this.children.delete(view); }
  setBounds(bounds: Rect) { this.bounds = bounds; }
  setBackgroundColor() {}
}

class Contents extends EventEmitter {
  url = 'about:blank';
  file = '';
  attached = false;
  readonly calls: Array<{ method: string; params: unknown }> = [];
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    on() {},
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      this.calls.push({ method, params });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'page' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
      if (method === 'Accessibility.getFullAXTree') {
        return { nodes: [{ nodeId: basename(this.url), role: { value: 'heading' }, name: { value: 'Fixture heading' } }] };
      }
      if (method === 'Runtime.evaluate') {
        return { result: { value: { passwordFields: 0, otpFields: 0, frameUrls: [], url: this.url } } };
      }
      return {};
    },
  };
  async loadURL(url: string) { this.url = url; }
  async loadFile(path: string) { this.file = basename(path); }
  getURL() { return this.url; }
  getTitle() { return 'Fixture page'; }
  isLoading() { return false; }
  isDestroyed() { return false; }
  stop() {}
  focus() {}
  incrementCapturerCount() {}
  setWindowOpenHandler() {}
  async executeJavaScript() { return true; }
}

class Window extends EventEmitter {
  constructor(private readonly bounds: Rect = { x: 0, y: 0, width: 1200, height: 800 }) { super(); }
  contentView = new Container();
  webContents = new Contents();
  closed = false;
  setContentView(view: Container) { this.contentView = view; }
  getContentSize() { return [this.bounds.width, this.bounds.height]; }
  getBounds() { return this.bounds; }
  setTitle() {}
  isDestroyed() { return this.closed; }
  focus() {}
  close() { this.emit('close', {}); this.closed = true; }
}

export async function proveBrowserPaneParts(record: (part: string) => void): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'browser-pane-proof-'));
  const views: Array<Container & { webContents: Contents }> = [];
  const windows: Window[] = [];
  const revealed: string[] = [];
  const loaded: string[] = [];
  const removed: string[] = [];
  const session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    extensions: {
      async loadExtension(path: string, options: unknown) {
        assert.deepEqual(options, { allowFileAccess: false });
        loaded.push(path);
        return { id: basename(path), name: basename(path), path };
      },
      removeExtension(id: string) { removed.push(id); },
    },
  });
  const win = new Window();
  const electron = {
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    WebContentsView: class extends Container {
      webContents = new Contents();
      constructor() { super(); views.push(this); }
    },
    View: Container,
    BaseWindow: class extends Window { constructor(bounds: Rect) { super(bounds); windows.push(this); } },
    session: { fromPartition: () => session },
    shell: { showItemInFolder: (path: string) => revealed.push(basename(path)) },
  } as unknown as BrowserPaneElectron;
  const pane = new BrowserPane(win as unknown as BrowserPaneWindow, electron, () => {}, home,
    undefined, { has: async () => ({ username: false, password: false }), read: async () => ({}) },
    undefined, undefined, {
      platform: 'linux', home, messagesDbOverride: join(home, 'messages.db'),
      exec: async () => { throw new Error('Unexpected Messages read'); },
      exists: () => false, nowMs: () => 0, sleep: async () => {},
    });

  try {
    const url = 'https://example.test/page';
    await pane.agentAction('open', { url, show: true });
    const page = views.find((view) => view.webContents.url === url);
    const toolbar = views.find((view) => view.webContents.file === 'browser-toolbar.html');
    assert.ok(page && toolbar);

    const snapshot = await pane.agentAction('snapshot', {});
    assert.equal(snapshot.url, 'https://example.test/page');
    assert.match(JSON.stringify(snapshot), /Fixture heading/);
    record('agent-drive');

    const handoff = await pane.agentAction('handoff', { note: 'Please review this page' });
    assert.equal((handoff.handoff as { mode: string }).mode, 'handed-off');
    assert.equal((await pane.agentAction('state', {})).url, 'https://example.test/page');
    await assert.rejects(pane.agentAction('snapshot', {}), { code: 'handed-off' });
    record('handoff');

    // Resolve a CDP response after the drive loses ownership. The stale result must never reach the caller.
    toolbar.webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
    await pane.agentAction('takeover', {});
    const send = page.webContents.debugger.sendCommand;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    page.webContents.debugger.sendCommand = async (method, params) => {
      if (method === 'Accessibility.getFullAXTree') {
        entered.resolve();
        await release.promise;
      }
      return send(method, params);
    };
    const stale = pane.agentAction('snapshot', {});
    await Promise.race([entered.promise, stale.then(() => assert.fail('Snapshot never reached CDP'))]);
    try {
      await pane.agentAction('handoff', {});
    } finally {
      release.resolve();
    }
    await assert.rejects(stale, { code: 'handed-off' });
    record('drive-epoch');

    page.webContents.emit('dom-ready');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(page.webContents.calls.find(({ method }) => method === 'Runtime.addBinding')?.params,
      { name: '__elanousOtp', executionContextName: 'elanous-otp' });
    assert.ok(page.webContents.calls.some(({ method, params }) =>
      method === 'Runtime.evaluate' && (params as { contextId?: number }).contextId === 7));
    record('otp-device');

    pane.toggleWorld();
    const drawer = views.find((view) => view.webContents.file === 'world-drawer.html');
    assert.ok(drawer && win.contentView.children.has(drawer));
    pane.toggleWorld();
    assert.equal(win.contentView.children.has(drawer), false);
    record('world');

    assert.equal(pane.popOut(), true);
    assert.ok(windows[0]?.contentView.children.has(page));
    const { x, y, width, height } = windows[0].getBounds();
    // Shipped pop-out size, toolbar, tabs, thumbnail strip, and handoff frame.
    assert.deepEqual({ x, y, width, height }, { x: 0, y: 0, width: 1100, height: 780 });
    assert.deepEqual(page.bounds, { x: 3, y: 133, width: 1094, height: 644 });
    assert.equal(win.contentView.children.has(page), false);
    pane.dockBack();
    assert.equal(windows[0]?.closed, true);
    assert.ok(win.contentView.children.has(page));
    record('popout');

    const folder = join(home, 'extension');
    mkdirSync(folder);
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Fixture Extension', version: '1.0' }));
    assert.deepEqual(await pane.installExtensionFolder(folder, 'folder'), { ok: true, note: 'Added Fixture Extension' });
    const installed = loaded.find((path) => basename(path).startsWith('Fixture-Extension-'));
    assert.ok(installed);
    assert.ok(pane.extensionsMenuTemplate().some((row) => row.label === 'Fixture Extension 1.0'));
    await pane.setExtensionEnabled(installed, false);
    assert.deepEqual(removed, [basename(installed)]);
    assert.ok(pane.extensionsMenuTemplate().some((row) => row.label === 'Fixture Extension 1.0 — off'));
    record('extensions');

    const item = Object.assign(new EventEmitter(), { getFilename: () => 'report.txt', setSavePath() {} });
    session.emit('will-download', { preventDefault() {} }, item, page.webContents);
    const downloads = () => pane.menuTemplate().find((row) => row.label === 'Downloads')?.submenu;
    const pending = downloads()?.find((row) => row.label === 'report.txt — downloading');
    assert.equal(pending?.enabled, false);
    assert.ok(pending?.click);
    pending.click();
    assert.deepEqual(revealed, []);
    item.emit('done', {}, 'completed');
    assert.deepEqual(revealed, ['report.txt']);
    const done = downloads()?.find((row) => row.label === 'report.txt');
    assert.equal(done?.enabled, true);
    assert.ok(done?.click);
    done.click();
    assert.deepEqual(revealed, ['report.txt', 'report.txt']);
    record('menu');
  } finally {
    pane.closePopoutWindow();
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios = [{
  id,
  title: 'Each extracted browser pane behavior produces its own effect',
  async run({ recorder }) {
    try {
      await proveBrowserPaneParts((part) => recorder.event('browser-pane.part-effect', { part }));
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.message : String(error) };
    }
  },
}] satisfies readonly SimWorldScenario[];
