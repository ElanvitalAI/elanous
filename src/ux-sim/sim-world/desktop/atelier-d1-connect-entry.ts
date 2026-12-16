import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAtelierApp } from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import { prodInstanceRoot } from '../../../instance/resolve.js';
import { USER_CONFIG_VERSION } from '../../../nexus/config/types.js';
import { studioServerKey } from '../../../kit/studio-mcp/connect.js';
import type { SimWorldScenario } from '../types.js';

type Handler = (event: unknown, raw: string, relay: null) => Promise<{ state?: string }>;
type Item = { label?: string; click?: () => void; submenu?: Item[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-D1-CONNECT-ENTRY',
  title: 'Connect to local Elanous through the settings window IPC handler',
  async run(ctx) {
    const home = ctx.universeRoot;
    const configDir = prodInstanceRoot(home);
    mkdirSync(configDir, { recursive: true });
    const path = join(configDir, 'config.json');
    const original = Buffer.from(`{ "version": ${USER_CONFIG_VERSION}, "global": {}, "tabs": {}, "seed": ${ctx.seed}, "mcp": {"servers":[{"id":"other","command":["keep"]}]} }\r\n`);
    writeFileSync(path, original);

    // Substitute only Electron infrastructure. The menu, frame guard, IPC dispatcher and port are live.
    const handlers = new Map<string, Handler>();
    let menu: Item[] = [];
    let settings: Window | undefined;
    class Window extends EventEmitter {
      webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {}, executeJavaScript() {},
      });
      async loadFile(file: string) { if (file.endsWith('settings.html')) settings = this; }
    }
    const app = Object.assign(new EventEmitter(), {
      requestSingleInstanceLock: () => true, whenReady: async () => {}, setName() {}, setAboutPanelOptions() {},
      getLocale: () => 'ko', getPath: () => home, getAppPath: () => resolve(import.meta.dirname, '../../../../apps/desktop'),
    });
    await startAtelierApp({
      app, BrowserWindow: Window, safeStorage: {}, dialog: {},
      ipcMain: Object.assign(new EventEmitter(), { handle: (key: string, fn: Handler) => handlers.set(key, fn) }),
      Menu: { buildFromTemplate: (items: Item[]) => items, setApplicationMenu: (items: Item[]) => { menu = items; } },
    } as unknown as Parameters<typeof startAtelierApp>[0], {
      platform: 'win32', args: [], isolatedUserData: home, studioHome: home,
    });
    menu.flatMap(item => item.submenu ?? []).find(item => item.label === t('ko', 'settings.title'))?.click?.();
    assert.ok(settings);
    const sender = settings.webContents;
    const accept = handlers.get('elanous:grant:accept')!;
    async function invoke(action: string, expected: string) {
      const { state } = await accept({ sender, senderFrame: sender.mainFrame }, JSON.stringify({ action, name: '' }), null);
      ctx.recorder.event('desktop.check', { action, state, expected });
      assert.equal(state, expected);
    }
    await invoke('elanousStatus', 'disconnected');
    await invoke('elanousConnect', 'connected');
    const connected = readFileSync(path);
    const cfg = JSON.parse(connected.toString());
    const [other, server, ...extra] = cfg.mcp.servers;
    assert.deepEqual({ ...cfg, mcp: { ...cfg.mcp, servers: [other, ...extra] } }, JSON.parse(original.toString()));
    assert.equal(server.id, studioServerKey);
    cfg.mcp.enabled = false;
    const disabled = JSON.stringify(cfg);
    writeFileSync(path, disabled);
    await invoke('elanousStatus', 'disabled');
    await invoke('elanousConnect', 'disabled');
    assert.equal(readFileSync(path, 'utf8'), disabled);
    writeFileSync(path, connected);
    await invoke('elanousStatus', 'connected');
    await invoke('elanousDisconnect', 'disconnected');
    assert.ok(readFileSync(path).equals(original));

    // Dotfiles symlink: settings IPC connect and disconnect keep the link intact and restore target bytes.
    const dotfilesDir = join(home, 'dotfiles');
    mkdirSync(dotfilesDir, { recursive: true });
    const target = join(dotfilesDir, 'elanous-config.json');
    writeFileSync(target, original);
    rmSync(path);
    let linked = false;
    try {
      symlinkSync(target, path, process.platform === 'win32' ? 'file' : undefined);
      linked = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EPERM') throw error;
    }
    if (linked) {
      await invoke('elanousStatus', 'disconnected');
      await invoke('elanousConnect', 'connected');
      assert.equal(lstatSync(path).isSymbolicLink(), true);
      assert.equal(JSON.parse(readFileSync(target, 'utf8')).mcp.servers.at(-1).id, studioServerKey);
      await invoke('elanousDisconnect', 'disconnected');
      assert.equal(lstatSync(path).isSymbolicLink(), true);
      assert.ok(readFileSync(target).equals(original));
    }
    return { ok: true };
  },
}];
