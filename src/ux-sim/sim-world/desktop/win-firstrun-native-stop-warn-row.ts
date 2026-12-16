import assert from 'node:assert/strict';
import { FirstRunSetup, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-FIRSTRUN-NATIVE-STOP-WARN-ROW',
  title: 'Windows shows one native stop warning and still opens WSL',
  async run(ctx) {
    const opened: string[] = [];
    const unexpected = (): never => { throw new Error('unexpected host operation'); };
    const deps: SetupDeps = {
      platform: 'win32', uid: 0, flow: 'wsl',
      detect: async () => ({ state: 'healthy', bin: 'wsl', baseUrl: 'existing-wsl' }),
      resolveBin: () => 'native', isRegistered: () => true, health: unexpected,
      runCli: async () => ({ code: 0, stdout: '{"results":{"items":[],"exitCode":0}}' }),
      run: unexpected, httpGet: unexpected, saveInstaller: unexpected, spawnSignIn: unexpected,
      openInPane: unexpected, readConsent: () => null, writeConsent: unexpected, sleep: unexpected,
      openApp: url => opened.push(url),
    };
    const setup = new FirstRunSetup(deps);
    const back = new FirstRunSetup({ ...deps, flow: 'first-run',
      detect: async () => ({ state: 'healthy', bin: 'native', baseUrl: 'native' }),
    });
    const installer = { install: async () => ({ ok: true, native: true, restartPending: false }) };
    const warning = '네이티브 데몬을 중지하지 못했습니다. Windows 설치는 그대로 유지됩니다. elanous doctor --native로 확인하세요.';
    try {
      for (const outcome of ['reject', 'reject', 'success', 'false']) {
        let atOpen: string | undefined;
        const unsubscribe = setup.onChange(view => {
          if (view.steps.some(step => step.id === 'open' && step.status === 'running')) atOpen = view.nativeStopWarning;
        });
        await setup.start(installer, 'ko', undefined, {
          ask: unexpected,
          native: { resolveBin: () => null, retire: async () => {
            if (outcome === 'reject') throw new Error('locked');
            return outcome === 'success';
          } },
        });
        unsubscribe();
        assert.equal(atOpen, outcome === 'success' ? undefined : warning);
        assert.equal(setup.snapshot().nativeStopWarning, atOpen);
        assert.equal(setup.snapshot().finished, true);
        ctx.recorder.event('windows.native.retire', { outcome, warning: atOpen, opened: opened.at(-1) });
      }
      await back.start(installer, 'ko', 'native');
      assert.equal(back.snapshot().nativeStopWarning, undefined);
      assert.equal(back.snapshot().finished, true);
      assert.deepEqual(opened, ['existing-wsl', 'existing-wsl', 'existing-wsl', 'existing-wsl', 'native']);
    } finally { setup.dispose(); back.dispose(); }
    return { ok: true };
  },
}];
