import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { OnboardingDeps, OnboardingReport } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

async function check(deps: Omit<OnboardingDeps, 'exists' | 'run'>, expected: string) {
  const probes: string[] = [];
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    out: { log: (line) => lines.push(line) },
    setExitCode: () => {},
    onboardingDeps: {
      ...deps,
      exists: (file) => {
        if (file.endsWith('auth.json')) probes.push(file);
        return file === expected;
      },
      run: (cmd, args) => {
        if (cmd === 'sh' && args[1] === 'command -v codex') return { code: 0, stdout: '/bin/codex' };
        if (cmd === 'where' && args[0] === 'codex') return { code: 0, stdout: 'C:\\bin\\codex.exe' };
        return null;
      },
    },
  });
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--json']);
  const report = JSON.parse(lines.join('\n')) as OnboardingReport;
  assert.deepEqual(probes, [expected]);
  assert.equal(report.tools.find((row) => row.tool === 'codex-cli')?.signedIn, true);
  return report.side;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-CODEX-HOME',
  title: 'Codex credentials follow the target path rules across WSL and Windows hosts',
  async run(ctx) {
    const wsl = await check({
      hostPath: win32, platform: 'linux', home: '/home/s', procVersion: () => 'Linux microsoft-standard-WSL2',
      env: { PATH: '/usr/bin', CODEX_HOME: '/workspace/codex' },
    }, '/workspace/codex/auth.json');
    assert.equal(wsl, 'wsl');
    const windows = await check({
      hostPath: posix, platform: 'win32', home: 'C:\\Users\\s',
      env: { USERPROFILE: 'C:\\Users\\s', CODEX_HOME: 'D:\\custom' },
    }, 'D:\\custom\\auth.json');
    assert.equal(windows, 'native');
    ctx.recorder.event('onboarding.doctor.codex-home', { wsl, windows });
    return { ok: true };
  },
}];
