import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { checkMixedSetupLog } from './build-sim-device-korean-log.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SETUP-ERRORS-KEEP-THEIR-KOREAN',
  title: 'Korean setup errors remain letter for letter',
  async run(ctx) {
    ctx.readProduct('scripts/windows-setup.ps1');
    ctx.readProduct('apps/desktop/src/first-run-win.ts');
    const played = await checkMixedSetupLog(ctx.universeRoot);
    assert.deepEqual([played.failed, played.harnessOutput.includes('ok winget-fails-twice'), played.messages.filter(line => line === '준비 완료').length], [true, true, 2]);
    ctx.recorder.event('setup.korean-errors', { failedInstaller: true, mixedEncoding: true });
    return { ok: true };
  },
}];
