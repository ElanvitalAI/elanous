import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import {
  startAtelierShell, type AtelierShellDeps,
} from '../../../../apps/desktop/src/atelier-app/app-shell.js';
import type { AutoUpdaterLike } from '../../../../apps/desktop/src/auto-update.js';
import { atelierProduct } from '../../../../apps/desktop/src/booth-studio/atelier-product.js';
import { BoothStudioOpener } from '../../../../apps/desktop/src/booth-studio/booth-studio-window.js';
import type { SimWorldScenario } from '../types.js';

type Check = (name: string, actual: unknown, expected: unknown) => void;

async function exercise(platform: 'win32' | 'darwin', root: string, check: Check) {
  const events = new EventEmitter();
  const lifecycle: string[] = [];
  const windows: string[] = [];
  const loaded: string[] = [];
  const warnings: string[] = [];
  const modals: string[] = [];
  let focused = 0;
  let close: (() => void) | undefined;
  let menu: Parameters<AtelierShellDeps['setMenu']>[0] = [];
  let about: string | undefined;
  let name: string | undefined;
  let requestedFeed: string | undefined;
  let checks = 0;
  const feed = 'https://updates.example.invalid/standalone/';
  const updater: AutoUpdaterLike = Object.assign(new EventEmitter(), {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: false,
    setFeedURL: (options: Parameters<NonNullable<AutoUpdaterLike['setFeedURL']>>[0]) => {
      requestedFeed = options.provider === 'generic' ? options.url : undefined;
    },
    async checkForUpdates() {
      checks += 1;
      const response = new Response(null, { status: 404 });
      throw new Error(`HTTP ${response.status}`);
    },
  });
  const html = join(root, 'apps/desktop/src/booth-studio/booth-studio.html');
  await startAtelierShell({
    platform,
    locale: () => 'en',
    app: Object.assign(events, {
      requestSingleInstanceLock: () => { lifecycle.push('lock'); return true; },
      whenReady: async () => { lifecycle.push('ready'); },
      quit: () => { lifecycle.push('quit'); },
      setName: (value: string) => { name = value; },
      setAboutPanelOptions: ({ applicationName }: { applicationName: string }) => { about = applicationName; },
    }),
    studio: locale => new BoothStudioOpener({
      locale,
      htmlPath: html,
      createWindow: options => {
        windows.push(options.title);
        return {
          webContents: {
            setWindowOpenHandler: () => {},
            on: () => {},
            session: { on: () => {} },
          },
          loadFile: async path => { loaded.push(path); },
          isDestroyed: () => false,
          isMinimized: () => false,
          restore: () => {},
          focus: () => { focused += 1; },
          on: (_event, listener) => { close = listener; },
        };
      },
    }),
    setMenu: items => { menu = items; },
    showAbout: () => { modals.push('about'); },
    showNotices: () => { modals.push('notices'); },
    updates: {
      isPackaged: true,
      currentVersion: '0.4.17',
      env: {},
      feed,
      loadUpdater: () => updater,
      warn: line => warnings.push(line),
    },
  });

  try {
    check('lock precedes ready', lifecycle, ['lock', 'ready']);
    check('one studio title', windows, ['Atelier · Pavilion']);
    check('shared page loaded', loaded, [html]);
    check('application name', name, atelierProduct.appName('en'));
    check('About name', about, atelierProduct.displayName('en'));
    check('product menu label', menu.flatMap(item => item.submenu ?? []).some(
      item => item.label === `About ${atelierProduct.appName('en')}`,
    ), true);
    events.emit('second-instance');
    check('second launch focuses existing window', [windows.length, focused], [1, 1]);
    check('standalone feed requested', [requestedFeed, checks], [feed, 1]);
    check('missing feed is up to date', menu.flatMap(item => item.submenu ?? []).some(
      item => item.label === 'Up to date',
    ), true);
    check('missing feed has no warning or modal', [warnings, modals], [[], []]);
    close?.();
    events.emit('window-all-closed');
    check('close lifecycle', lifecycle, platform === 'win32' ? ['lock', 'ready', 'quit'] : ['lock', 'ready']);
    if (platform === 'darwin') {
      events.emit('activate');
      check('Dock reopens studio after close', windows, ['Atelier · Pavilion', 'Atelier · Pavilion']);
    }
  } finally {
    events.emit('will-quit');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-STANDALONE-APP',
  title: 'Standalone studio lifecycle and unpublished update feed',
  async run(ctx) {
    const failures: string[] = [];
    for (const platform of ['win32', 'darwin'] as const) {
      await exercise(platform, ctx.universeRoot, (name, actual, expected) => {
        ctx.recorder.event('desktop.check', { platform, name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${platform} ${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      });
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
