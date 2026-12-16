import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/atelier-product.yaml';
import type { SimWorldScenario } from '../types.js';

// Each Electron process owns its own scheme registry and Bun plugin cache.
export function launchProbe(entry: 'atelier' | 'elanous' | 'elanous-win32' | 'opener') {
  const home = mkdtempSync(join(tmpdir(), 'scheme-'));
  try {
    const child = Bun.spawnSync([process.execPath, import.meta.path, entry, home], {
      env: {
        ...process.env, HOME: home, USERPROFILE: home, ELANOUS_CONFIG_DIR: home,
        APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
      },
    });
    if (child.exitCode !== 0) {
      const stderr = child.stderr.toString();
      throw new Error(stderr.match(/^(?:error|\w*Error): .+$(?:\r?\n[ \t]*at .+$)?/m)?.[0] ?? (stderr || String(child.signalCode)));
    }
    return child.stdout.toString().trim().split('\n').at(-1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function probe(entry: string) {
  const home = process.argv[3];
  assert.ok(home && home === process.env.HOME);
  if (entry === 'elanous-win32') Object.defineProperty(process, 'platform', { value: 'win32' });
  const isElanous = entry === 'elanous' || entry === 'elanous-win32';
  const events: string[] = [];
  let ready = false;
  let scheme: string | undefined;
  const stop = new Error('stop before desktop services start');
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home, getAppPath: () => home, getLocale: () => 'en',
    requestSingleInstanceLock: () => true, setName() {}, setAboutPanelOptions() {},
    whenReady() {
      ready = true;
      events.push('ready');
      if (isElanous) throw stop;
      return Promise.resolve();
    },
  });
  const protocol = {
    registerSchemesAsPrivileged(schemes: { scheme: string }[]) {
      if (ready) throw new Error('protocol.registerSchemesAsPrivileged should be called before app is ready');
      assert.equal(schemes.length, 1);
      scheme = schemes[0].scheme;
      events.push('register');
    },
  };
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {},
      session: Object.assign(new EventEmitter(), {
        protocol: { handle(name: string) {
          assert.ok(scheme && name === scheme);
          events.push('handle');
        } },
      }),
    });
    isDestroyed() { return false; }
    async loadFile(path: string) {
      if (path.endsWith('booth-studio.html')) events.push('load');
    }
  }
  Object.assign(process.versions, { electron: 'fake' });
  Bun.plugin({ name: 'fake-electron', setup(build) {
    build.module('electron', () => ({ loader: 'object', exports: { app, protocol, shell: {} } }));
  } });
  if (entry === 'atelier') {
    writeFileSync(join(home, policy.code_entry.skip_marker), '');
    const { startAtelierApp } = await import('../../../../apps/desktop/src/atelier-app/app-shell.js');
    await startAtelierApp({
      app, BrowserWindow, ipcMain: Object.assign(new EventEmitter(), { handle() {} }),
      Menu: { buildFromTemplate() {}, setApplicationMenu() {} },
    } as unknown as Parameters<typeof startAtelierApp>[0], { platform: 'win32', args: [], isolatedUserData: home });
    assert.deepEqual(events, ['register', 'ready', 'handle', 'load']);
  } else if (isElanous) {
    try { await import('../../../../apps/desktop/src/main.js'); }
    catch (error) { if (error !== stop) throw error; }
    assert.deepEqual(events, ['register', 'ready']);
  } else {
    const { BoothStudioOpener, registerBoothStudioSchemes } = await import('../../../../apps/desktop/src/booth-studio/booth-studio-window.js');
    const create = () => new BoothStudioOpener({ htmlPath: home, createWindow: () => { throw new Error('unexpected window'); } });
    assert.throws(create, /registerBoothStudioSchemes/);
    registerBoothStudioSchemes();
    registerBoothStudioSchemes();
    await app.whenReady();
    create();
    assert.deepEqual(events, ['register', 'ready']);
  }
  console.log(events.join(' > '));
}

if (import.meta.main) await probe(process.argv[2]);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-WIN-LAUNCH-SCHEME',
  title: 'Desktop scheme registration precedes readiness on both launch paths',
  async run(ctx) {
    try {
      for (const entry of ['atelier', 'elanous', 'elanous-win32', 'opener'] as const) {
        ctx.recorder.event('desktop.check', { entry, trace: launchProbe(entry) });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
