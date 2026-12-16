import assert from 'node:assert/strict';
import { APP_MENU_LAYOUT, installAppMenu } from '../../../../apps/desktop/src/shell/app-menu.js';
import { createShellContext } from '../../../../apps/desktop/src/shell/shell-context.js';
import type { ElectronMainRuntime, ElectronMenuItemOption, ShellHostWindow } from '../../../../apps/desktop/src/shell/shell.contract.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-UPGRADE-MENU',
  title: 'File › 개발 환경 → Windows doctor IPC → resumed kit → File › 개발 환경 → native originals',
  async run(ctx) {
    const reports: string[] = [];
    const outcome = await runUpgrade(ctx, async (flag, localAppData, runCli) => {
      let template: ElectronMenuItemOption[] = [];
      let progress: AbortSignal | undefined;
      let closed = false;
      const window = { isDestroyed: () => closed, close: () => { closed = true; } } as unknown as ShellHostWindow;
      const electron = {
        app: { getLocale: () => 'ko', getPath: () => localAppData, getVersion: () => 'test' },
        Menu: { buildFromTemplate: (items: ElectronMenuItemOption[]) => items,
          setApplicationMenu: (items: ElectronMenuItemOption[]) => { template = items; } },
        dialog: { async showMessageBox(first: unknown, second?: { signal: AbortSignal; message: string }) {
          if (second) {
            assert.equal(first, window);
            assert.equal(second.message, '모드를 전환하고 있습니다…');
            progress = second.signal;
          } else {
            const dialog = first as { type: string; message: string; detail?: string };
            if (dialog.type === 'question') assert.match(dialog.detail!, /Windows 원본/);
            else reports.push(dialog.message);
          }
          return { response: 1 };
        } },
      } as unknown as ElectronMainRuntime;
      const runtime = createShellContext({ electron, platform: 'win32', paths: { distDir: '', appIconPath: '' } });
      runtime.ctx.state.window = window;
      for (const menu of APP_MENU_LAYOUT.menus) if ('items' in menu) for (const item of menu.items.flatMap(item => item.kind === 'submenu' ? item.items : [item])) {
        if ('action' in item) runtime.registry.menuActions.set(item.action, { click: () => assert.fail('unrelated action') });
        if ('slot' in item) runtime.registry.menuSlots.set(item.slot, () => []);
      }
      installAppMenu(runtime, { env: { ...process.env, LOCALAPPDATA: localAppData }, runCli: async args => {
        assert.deepEqual(args, ['doctor', flag, '--yes', '--json']);
        assert.equal(progress?.aborted, false);
        return runCli(args);
      } });
      runtime.ctx.services.rebuildMenu();
      const file = template.find(item => item.label === 'File')?.submenu;
      assert.ok(file && !file.some(item => /WSL|네이티브/.test(item.label ?? '')));
      const actions = file.find(item => item.label === '개발 환경')?.submenu?.filter(item => /WSL|네이티브/.test(item.label ?? ''));
      assert.deepEqual(actions?.map(item => item.label), [flag === '--wsl' ? 'Linux side (WSL)…' : '네이티브로 돌아가기']);
      await actions![0]!.click!({ checked: false });
      assert.equal(progress?.aborted, true);
      assert.ok(runtime.ctx.state.window === window && !window.isDestroyed());
    });
    assert.equal(reports.length, 11);
    assert.match(reports.splice(2, 1)[0]!, /네이티브 모드를 선택/);
    assert.match(reports[0]!, /관리자 승인을 거절.*네이티브 모드를 유지/);
    assert.match(reports[1]!, /Windows를 재시작/);
    assert.match(reports[2]!, /Windows를 재시작/);
    assert.match(reports[3]!, /다시 시도/);
    assert.doesNotMatch(reports[3]!, /선택했습니다/);
    assert.match(reports[4]!, /네이티브 모드를 선택/);
    assert.match(reports[6]!, /네이티브 모드를 선택/);
    assert.match(reports[8]!, /다시 시도/);
    assert.doesNotMatch(reports[8]!, /선택했습니다/);
    assert.match(reports[9]!, /네이티브 모드를 선택/);
    return outcome;
  },
}];
