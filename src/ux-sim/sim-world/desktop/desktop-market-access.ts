// Done when: On one personal machine, the default desktop menu exposes Marketplace at /app/market without enterprise setup.
// Done when: Installing a member app creates a durable registry entry and a Linux launcher on that machine.
// Done when: The installed app opens its exact member URL in a sandboxed, isolated window.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopMenuRoutes } from '../../../../apps/desktop/src/menu-routes.js';
import { createInstalledAppStore } from '../../../../apps/desktop/src/installed-apps.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-MARKET-ACCESS',
    title: 'Desktop marketplace entry and member app installation on one personal machine',
    async run(ctx) {
      ctx.recorder.step('personal desktop marketplace');
      const menu = desktopMenuRoutes({ showBeta: false });
      const market = menu.some((entry) => entry.label === 'Marketplace' && entry.path === '/app/market');
      ctx.recorder.event('desktop.market-menu', { menu, market });

      ctx.recorder.step('install member app');
      const options = {
        stateDir: join(ctx.universeRoot, 'state'),
        shortcutsDir: join(ctx.universeRoot, 'applications'),
        platform: 'linux' as const,
        desktopBinaryPath: join(ctx.universeRoot, 'elanous-desktop'),
      };
      const store = createInstalledAppStore(options);
      const installed = store.install({
        appSlug: 'daily-brief', title: 'Daily Brief',
        entryUrl: 'https://daily-brief.elanous.app/', version: '1.0.0',
      });
      const reopened = createInstalledAppStore(options);
      const persisted = reopened.get('daily-brief');
      const launcher = installed.shortcutPath && existsSync(installed.shortcutPath)
        ? readFileSync(installed.shortcutPath, 'utf8') : '';
      const installOk = persisted?.version === '1.0.0' && launcher.includes('--elanous-app=daily-brief');
      ctx.recorder.event('desktop.member-app-install', { persisted, launcherExists: !!launcher, installOk });

      ctx.recorder.step('open installed app');
      const window = reopened.windowOptions('daily-brief');
      const windowOk = window?.entryUrl === 'https://daily-brief.elanous.app/'
        && window.webPreferences.sandbox === true
        && window.webPreferences.contextIsolation === true
        && window.webPreferences.nodeIntegration === false
        && window.webPreferences.partition === 'persist:elanous-app-daily-brief';
      ctx.recorder.event('desktop.member-app-window', { window, windowOk });

      if (!market) return { ok: false, diff: 'default desktop menu does not expose Marketplace at /app/market', reason: 'default desktop menu does not expose Marketplace at /app/market' };
      if (!installOk) return { ok: false, diff: 'member app registry or Linux launcher missing', reason: 'member app registry or Linux launcher missing' };
      if (!windowOk) return { ok: false, diff: 'member app window is not isolated or has the wrong URL', reason: 'member app window is not isolated or has the wrong URL' };
      return { ok: true };
    },
  },
];
