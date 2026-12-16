import assert from 'node:assert/strict';
import { readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { wslBrowserCommand } from '../../../onboarding/subscription-sign-in.js';
import { liveOnboardingFixRunner } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-PS-CHILD-MODULEPATH',
  title: 'doctor preserves pwsh modules and isolates the legacy SHA256 check',
  async run(ctx) {
    const parent = { NODE_ENV: 'test' as const, ProgramFiles: 'C:\\Program Files', PSModulePath: 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\other', TEMP: 'C:\\fixture' };
    const body = ' -NoProfile -Command "(Get-FileHash -LiteralPath $env:TEMP\\sample -Algorithm SHA256).Hash"';
    for (const modern of [true, false]) {
      const calls: string[][] = [];
      const fix = liveOnboardingFixRunner('win32', parent, (file, args, options) => {
        if (file === 'C:\\Program Files\\PowerShell\\7\\pwsh.exe') return modern ? { status: 0, stdout: '7.5.1' } : { status: null };
        calls.push([file, ...args]);
        assert.equal(options.env?.TEMP, 'C:\\fixture');
        assert.equal(options.env?.PSModulePath, modern ? parent.PSModulePath : undefined);
        return { status: 0 };
      });
      assert.equal(fix('powershell' + body).code, 0);
      const exe = modern ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' : 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
      assert.deepEqual(calls, [['cmd', '/d', '/s', '/c', `""${exe}"${body}"`]]);
      assert.equal(parent.PSModulePath, 'C:\\Program Files\\PowerShell\\7\\Modules;C:\\other');
      ctx.recorder.event('doctor.powershell.child', { exe, inherited: modern });
    }
    const script = wslBrowserCommand({ NODE_ENV: 'test', PATH: '' });
    try {
      assert.match(readFileSync(script, 'utf8'), /unset PSModulePath\nexec powershell\.exe -NoProfile /,
        'WSL interop is outside native child resolution and clears PSModulePath in sh');
    } finally {
      unlinkSync(script);
      rmdirSync(dirname(script));
    }
    return { ok: true };
  },
}];
