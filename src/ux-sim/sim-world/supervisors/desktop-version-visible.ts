import { installAppMenu } from '../../../../apps/desktop/src/shell/app-menu.js';
import { createAppWindow, installNavigationServices } from '../../../../apps/desktop/src/shell/app-window.js';
import { fakeElectron } from '../../../../apps/desktop/src/shell/app-window.fixture.js';
import { DESKTOP_FEATURES } from '../../../../apps/desktop/src/shell/feature-list.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMenuItemOption } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'DESKTOP-VERSION-VISIBLE',
  title: 'First Windows window exposes the running release or prerelease in Elanous',
  async run(ctx) {
    const cases = [
      ['ko-KR', '0.4.21', '버전 0.4.21'],
      ['en-US', '0.4.21-dev.3', 'Version 0.4.21-dev.3'],
      ['ko', '0.4.22-rc.1', '버전 0.4.22-rc.1'],
    ] as const;
    const [locale, version, expected] = cases[Math.abs(ctx.seed - 1) % cases.length]!;
    const { electron, windows } = fakeElectron();
    Object.assign(electron.app, { getLocale: () => locale, getVersion: () => version, getPath: () => ctx.universeRoot });
    let menu: ElectronMenuItemOption[] = [];
    electron.Menu.setApplicationMenu = installed => { menu = installed as ElectronMenuItemOption[]; };
    const runtime = createShellContext({ electron, platform: 'win32', paths: { distDir: ctx.universeRoot, appIconPath: '' } });
    const { hooks, services } = runtime.ctx;
    installNavigationServices(runtime.ctx);
    installAppMenu(runtime);
    // main.ts owns these unrelated actions. Drive the real feature registrations and first-window menu install.
    for (const id of ['booth-studio.open', 'credits.redeem', 'project.open-folder', 'first-run.connect-subscription', 'first-run.sign-in', 'first-run.wsl']) {
      hooks.menuAction(id, { click() {} });
    }
    hooks.menuSlot('installed-apps', () => []);
    // Collect menu registrations without starting unrelated panels and their browser bridge.
    const menuContext = { ...runtime.ctx, hooks: { ...hooks, onWindowCreated() {} } };
    for (const feature of DESKTOP_FEATURES) feature.register(menuContext);
    services.checkDaemon = async () => {};
    createAppWindow(runtime);
    const items = menu.find(item => item.label === 'Elanous')?.submenu ?? [];
    const lines = items.filter(item => /^(버전|Version) /.test(item.label ?? ''));
    ctx.recorder.event('desktop:version', { locale, version, windows: windows.length, lines });
    return windows.length === 1 && lines.length === 1 && lines[0]?.label === expected && lines[0].enabled === false && !lines[0].click
      ? { ok: true }
      : { ok: false, reason: 'first-window-version', diff: JSON.stringify({ expected, items }) };
  },
}];
