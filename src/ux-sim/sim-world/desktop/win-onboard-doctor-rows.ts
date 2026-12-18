// WIN-ONBOARD-DOCTOR-NATIVE-WSL — `eln doctor --onboarding` through the real CLI entry on synthetic machines (no real host):
//   WIN-ONBOARD-DOCTOR-ROWS   clean Windows (WSL feature on · no distribution · nothing installed) → env rows + one row per tool,
//                             every row a fix or a person step (no dead end) · only --wsl offers a distribution install
//   WIN-ONBOARD-DOCTOR-ROWS-2 `--fix --yes` runs each fix line once (never a person step) · the WSL side reports agy off PATH as
//                             installed with a PATH fix and keeps the personal-Google-account note
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { expandPath, loadOnboardingPolicy, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

const WIN_ENV = { LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local', APPDATA: 'C:\\Users\\student\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\student', PATH: 'C:\\Windows' };

function cleanWindows(installed: string[] = []): OnboardingDeps {
  const files = new Set(installed);
  return {
    platform: 'win32', env: WIN_ENV, home: 'C:\\Users\\student', exists: (p) => files.has(p),
    run: (cmd, args) => {
      if (cmd === 'cmd' && args[1] === 'ver') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.26200.10248]' };
      if (cmd === 'wsl.exe') return { code: 0, stdout: '  NAME STATE VERSION\r\n'.split('').join('\u0000') };
      if (cmd === 'where') return { code: 1, stdout: '' };
      return null;
    },
  };
}

function wslSide(): OnboardingDeps {
  const files = new Set(['/home/student/.local/bin/agy', '/home/student/.local/bin']);
  return {
    platform: 'linux', env: { PATH: '/usr/bin' }, home: '/home/student', exists: (p) => files.has(p),
    procVersion: () => 'Linux version 6.18.58.1-microsoft-standard-WSL2',
    run: (cmd, args) => (cmd === 'sh' ? { code: 1, stdout: '' } : args[0] === '--version' ? { code: 0, stdout: '1.5.27\n' } : null),
  };
}

async function runDoctor(args: string[], probe: OnboardingDeps, fixRunner?: (line: string) => { code: number; output: string }): Promise<string[]> {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v: string) => { lines.push(v); } }, err: { error: () => {} }, setExitCode: () => {}, onboardingDeps: probe, ...(fixRunner ? { onboardingFixRunner: fixRunner } : {}) } as never);
  await program.parseAsync(['node', 'eln', 'doctor', ...args]);
  return lines;
}

type Report = { side: string; env: { id: string; status: string; fix?: string; value: string }[]; tools: { tool: string; status: string; installed: boolean; onPath: boolean | null; fix?: string; human?: string; notes?: string[] }[]; todo: number; ran?: { id: string; line: string; code: number }[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-ONBOARD-DOCTOR-ROWS',
    title: 'Clean Windows → env rows and one row per tool, each a fix or a person step',
    async run(ctx) {
      const r = JSON.parse((await runDoctor(['--onboarding', '--json'], cleanWindows())).join('\n')) as Report;
      assert.equal(r.side, 'native');
      const wsl = r.env.find((e) => e.id === 'wsl');
      assert.deepEqual(wsl, { id: 'wsl', status: 'info', value: 'WSL is optional' });
      const requested = JSON.parse((await runDoctor(['--onboarding', '--wsl', '--json'], cleanWindows())).join('\n')) as Report;
      assert.deepEqual(requested.env.find(e => e.id === 'wsl'), {
        id: 'wsl', status: 'fixable', value: 'WSL is on but has no Linux distribution', fix: 'wsl --install -d Ubuntu --no-launch',
      });
      for (const id of ['codex-cli', 'codex-desktop', 'claude-desktop', 'claude-code', 'antigravity-cli', 'antigravity-app', 'elanous-desktop']) {
        const row = r.tools.find((t) => t.tool === id);
        assert.ok(row, `row ${id}`);
        assert.equal(row.installed, false);
        assert.ok(row.fix || row.human || row.status === 'missing', `${id} has a next step`);
      }
      // PowerShell 7 (대표 12-10 22:3x): required user step — winget missing → the ZIP line
      const pwsh = r.tools.find((t) => t.tool === 'powershell-7') as { fix?: string; optional?: boolean } | undefined;
      assert.ok(pwsh && !pwsh.optional && /PowerShell\\7/.test(pwsh.fix ?? ''), 'PowerShell 7 row: required, ZIP into the user folder when winget is missing');
      const human = await runDoctor(['--classroom'], cleanWindows());
      assert.ok(human.at(-1)?.startsWith('To do:'), 'the --classroom alias prints the same report with a to-do line');
      const spec = loadOnboardingPolicy().tools.find(t => t.id === 'claude-code')!;
      const exe = expandPath(spec.paths!.win32![0]!, cleanWindows())!;
      const lines: string[] = [];
      const fixed = JSON.parse((await runDoctor(['--onboarding', '--fix', '--yes', '--json'], cleanWindows([exe]), line => {
        lines.push(line);
        return { code: 0, output: '' };
      })).join('\n')) as Report;
      const claude = fixed.tools.find(t => t.tool === spec.id);
      assert.ok(claude?.installed && claude.onPath === false && claude.status === 'human');
      assert.equal(claude.fix, undefined);
      assert.ok(claude.human?.includes(win32.dirname(exe)) && claude.human.includes('open a new terminal'));
      assert.ok(lines.length > 0);
      assert.deepEqual(lines.filter(line => /--user-path|SetEnvironmentVariable/i.test(line)), []);
      assert.ok(!fixed.ran?.some(step => step.id === spec.id));
      ctx.recorder.event('onboarding.doctor.rows', { side: r.side, todo: r.todo, tools: r.tools.map((t) => `${t.tool}:${t.status}`) });
      return { ok: true };
    },
  },
  {
    id: 'WIN-ONBOARD-DOCTOR-ROWS-2',
    title: '--fix --yes runs fix lines once · WSL side: agy off PATH → PATH fix · account note kept',
    async run(ctx) {
      const ranLines: string[] = [];
      const r = JSON.parse((await runDoctor(['--onboarding', '--fix', '--yes', '--json'], cleanWindows(), (line) => { ranLines.push(line); return { code: 0, output: '' }; })).join('\n')) as Report;
      assert.ok(r.ran && r.ran.length > 0, 'fix lines ran');
      assert.equal(new Set(ranLines).size, ranLines.length, 'each fix line once');
      assert.ok(!ranLines.some((l) => /sign in|open the app/i.test(l)), 'person steps are never run');
      assert.ok(!ranLines.some(line => /wsl/i.test(line)));
      const explicit: string[] = [];
      // WIN-WSL-UPGRADE-PATH (#46894): bare `doctor --wsl` is now the native→WSL switch · the WSL install line belongs to `--onboarding --wsl`
      await runDoctor(['--onboarding', '--wsl', '--fix', '--yes', '--json'], cleanWindows(), line => {
        explicit.push(line);
        return { code: 0, output: '' };
      });
      assert.deepEqual(explicit.filter(line => /wsl/i.test(line)), ['wsl --install -d Ubuntu --no-launch']);
      const w = JSON.parse((await runDoctor(['--onboarding', '--json'], wslSide())).join('\n')) as Report;
      assert.equal(w.side, 'wsl');
      const agy = w.tools.find((t) => t.tool === 'antigravity-cli');
      assert.ok(agy && agy.installed && agy.onPath === false && agy.status === 'fixable' && /\.local\/bin/.test(agy.fix ?? ''));
      assert.ok(agy.notes?.some((n) => /Workspace/.test(n)), 'personal Google account note');
      assert.ok(!w.tools.some((t) => t.tool === 'claude-desktop'), 'Windows-only apps are not WSL rows');
      ctx.recorder.event('onboarding.doctor.fix', { ran: r.ran.length, wslAgy: agy.status });
      return { ok: true };
    },
  },
];
