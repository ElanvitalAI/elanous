import { JSDOM } from 'jsdom';
import { mountElanous, elanousWords } from '../../../../apps/desktop/src/atelier-app/settings-window.js';
import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  id: 'ATELIER-D1-CONNECT-UNDO-FAIL',
  title: 'Show disconnect refusal and retry through settings IPC',
  async run(ctx) {
    const home = ctx.universeRoot;
    const configDir = prodInstanceRoot(home);
    mkdirSync(configDir, { recursive: true });
    const path = join(configDir, 'config.json');
    const original = Buffer.from(`{ "version": ${USER_CONFIG_VERSION}, "global": {}, "tabs": {}, "seed": ${ctx.seed}, "mcp": {"servers":[{"id":"other","command":["keep"]}]} }\r\n`);
    writeFileSync(path, original);

    // Substitute only Electron infrastructure. The menu, frame guard, IPC dispatcher and port are live.
    const revealed: string[] = [];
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
      shell: { showItemInFolder: (file: string) => revealed.push(file) },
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
    const { window } = new JSDOM('<section id="codex"></section>', { runScripts: 'outside-only' });
    try {
      let disconnectCalls = 0;
      let delayDisconnect: { started: { resolve: () => void }; gate: { promise: Promise<void> } } | undefined;
      Object.assign(window, { elanousGrant: { async accept(raw: string) {
        const { action } = JSON.parse(raw) as { action: string };
        if (action === 'elanousDisconnect') {
          disconnectCalls += 1;
          if (delayDisconnect) {
            const pending = delayDisconnect;
            delayDisconnect = undefined;
            pending.started.resolve();
            await pending.gate.promise;
          }
        }
        const reply = await accept({ sender, senderFrame: sender.mainFrame }, raw, null);
        ctx.recorder.event('desktop.check', { action, state: reply.state });
        return reply;
      } } });
      await window.eval(`(${mountElanous.toString()})(${JSON.stringify(elanousWords('ko'))})`);
      const card = window.document.querySelector<HTMLElement>('#elanous')!;
      async function press(selector: string, expected: string) {
        const rendered = Promise.withResolvers<void>();
        const observer = new window.MutationObserver(() => { observer.disconnect(); rendered.resolve(); });
        observer.observe(card, { attributes: true, attributeFilter: ['data-state'] });
        card.querySelector<HTMLButtonElement>(selector)!.click();
        await rendered.promise;
        assert.equal(card.dataset.state, expected);
      }
      await press('button', 'connected');
      const connected = readFileSync(path);
      const cfg = JSON.parse(connected.toString());
      const server = cfg.mcp.servers.find((row: { id: string }) => row.id === studioServerKey);
      server.command = ['edited'];
      const edited = JSON.stringify(cfg);
      writeFileSync(path, edited);
      const started = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      delayDisconnect = { started, gate };
      const failed = Promise.withResolvers<void>();
      const observer = new window.MutationObserver(() => {
        if (card.dataset.state === 'disconnectFailed') { observer.disconnect(); failed.resolve(); }
      });
      observer.observe(card, { attributes: true, attributeFilter: ['data-state'] });
      const button = card.querySelector<HTMLButtonElement>('button')!;
      button.click();
      await started.promise;
      window.dispatchEvent(new window.Event('focus'));
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(button.disabled, true);
      button.click();
      assert.equal(disconnectCalls, 1);
      gate.resolve();
      await failed.promise;
      assert.equal(card.dataset.state, 'disconnectFailed');
      assert.equal(disconnectCalls, 1);
      assert.equal(button.disabled, false);
      ctx.recorder.event('desktop.check', { action: 'focusDuringDisconnect', state: card.dataset.state, disconnectCalls });
      assert.equal(card.querySelector('.pill')!.textContent, '해제 실패');
      await press('button', 'disconnectFailed');
      assert.deepEqual(revealed, [path]);
      assert.equal(readFileSync(path, 'utf8'), edited);
      writeFileSync(path, connected);
      await press('.retry', 'disconnected');
      assert.ok(readFileSync(path).equals(original));
      return { ok: true };
    } finally { window.close(); }
  },
}];
