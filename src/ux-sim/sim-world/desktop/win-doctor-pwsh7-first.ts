import assert from 'node:assert/strict';
import { liveOnboardingFixRunner, loadOnboardingPolicy, settleOnboardingFixes, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-PWSH7-FIRST',
  title: 'doctor installs and verifies PowerShell before the next user fix',
  async run(ctx) {
    const policy = loadOnboardingPolicy();
    const body = ' -NoProfile -Command "Write-Output \'powershell untouched\'"';
    const modern = 'C:\\Users\\test\\Local\\Programs\\PowerShell\\7\\pwsh.exe';
    const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    for (const mode of ['winget', 'zip', 'invalid-version', 'winget-error', 'broken']) {
      const env = { NODE_ENV: 'test' as const, LOCALAPPDATA: 'C:\\Users\\test\\Local', PsModulePath: 'poison' };
      let attempted = false;
      let extracted = false;
      const version = () => attempted && (mode === 'winget' || (extracted && mode !== 'broken')) ? '7.5.2' : '';
      const deps: OnboardingDeps = {
        platform: 'win32', env, home: 'C:\\Users\\test', exists: file => attempted && file === modern,
        run(file, args) {
          if (file === 'where' && args[0] === 'winget' && mode !== 'zip') return { code: 0, stdout: 'C:\\winget.exe' };
          return file === modern ? { code: 0, stdout: version() } : null;
        },
      };
      const events: string[] = [];
      const actions: string[] = [];
      const runner = liveOnboardingFixRunner('win32', env, (file, args, options) => {
        if (file !== 'cmd') {
          assert.deepEqual(args, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()']);
          if (file === modern) actions.push(file);
          return file === modern ? { status: 0, stdout: version() } : { status: null };
        }
        const line = args[3]!;
        actions.push(line);
        if (line.startsWith('"winget install --id Microsoft.PowerShell --source winget --scope user')) {
          assert.ok(!attempted && mode !== 'zip' && !line.includes('||'));
          attempted = true;
          return { status: mode === 'winget-error' ? 1 : 0 };
        } else if (line.includes('Expand-Archive')) {
          assert.equal(attempted, mode !== 'zip');
          assert.ok(!extracted && mode !== 'winget');
          assert.ok(line.startsWith(`""${legacy}" -NoProfile`));
          assert.equal(options.env?.PsModulePath, undefined);
          extracted = attempted = true;
        } else if (line.includes('powershell untouched')) {
          assert.equal(options.env?.PsModulePath, mode === 'broken' ? undefined : 'poison');
        }
        return { status: 0 };
      });
      const result = settleOnboardingFixes(deps, runner, {
        policy: { ...policy, tools: [
          { id: 'fixture', label: 'Fixture', platforms: ['win32'], install: { win32: 'powershell.exe' + body } },
          ...policy.tools.filter(t => t.id === 'powershell-7'),
        ] },
        onEvent(e) { if (e.t === 'step') events.push(e.id + '.' + e.status); },
      });
      assert.equal(events[0], 'powershell-7.running');
      assert.equal(events[1], mode === 'broken' ? 'powershell-7.failed' : 'powershell-7.done');
      assert.equal(actions[1], modern);
      assert.equal(extracted, mode !== 'winget');
      if (mode !== 'winget' && mode !== 'zip') {
        assert.ok(actions[2]?.includes('Expand-Archive'));
        assert.equal(actions[3], modern);
      }
      assert.ok(actions.includes(`""${mode === 'broken' ? legacy : modern}"${body}"`));
      const row = result.report.tools.find(t => t.tool === 'powershell-7')!;
      assert.equal(row.status, mode === 'broken' ? 'fixable' : 'ok');
      if (mode === 'broken') assert.ok(row.human?.includes('5.1') && result.report.todo > 0);
      ctx.recorder.event('doctor.pwsh.first', { mode, events });
    }
    return { ok: true };
  },
}];
