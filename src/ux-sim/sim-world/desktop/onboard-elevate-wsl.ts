// ONBOARD-WSL-PRECHECK-ADD-LATER · ONBOARD-ELEVATE-ONCE (OP 12-10 · 대표 21:1x/21:5x/22:0x/22:1x) — `eln doctor --onboarding` through the
// real CLI entry on synthetic Windows machines (no real host):
//   ONBOARD-WSL-PRECHECK-ADD-LATER    build below 19041 · a policy off · virtualization off → the WSL row says «can be added later»
//                                     with what to do (Windows Update button), is not a to-do, and the native rows still complete
//   ONBOARD-WSL-PRECHECK-ADD-LATER-2  every precondition holds → WSL is a fix that needs one approval · a WSL already defaulting to
//                                     version 1 gets `wsl --set-default-version 2`
//   ONBOARD-ELEVATE-ONCE              --fix --yes --events: user lines run one by one, every administrator line in ONE elevated run,
//                                     events: waiting → approved → steps done → restart (resume at next sign-in)
//   ONBOARD-ELEVATE-ONCE-2            the person presses No → «declined», nothing elevated ran, the row stays a fix (retry) · a remote
//                                     session never tries the approval («unavailable»)
import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { AdminRunner, OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

const ENV = { LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local', APPDATA: 'C:\\Users\\student\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\student', PATH: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'AMD64' };
interface Facts { build: number; allowWsl?: 0 | 1; firmware?: boolean; hypervisor?: boolean; model?: string; rebootPending?: boolean; freeGb?: number; wsl?: 'none' | 'empty' | 'v1' }
function windows(f: Facts): OnboardingDeps {
  return {
    platform: 'win32', env: ENV, home: 'C:\\Users\\student', exists: () => false,
    run: (cmd, args) => {
      if (cmd === 'cmd' && args[1] === 'ver') return { code: 0, stdout: `Microsoft Windows [Version 10.0.${f.build}.1]` };
      if (cmd === 'wsl.exe' && args[0] === '-l') return f.wsl === 'none' || !f.wsl ? { code: 1, stdout: '' }
        : { code: 0, stdout: (f.wsl === 'empty' ? '  NAME STATE VERSION\r\n' : '  NAME STATE VERSION\r\n* Ubuntu Stopped 2\r\n').split('').join('\u0000') };
      if (cmd === 'wsl.exe' && args[0] === '--status') return { code: 0, stdout: f.wsl === 'v1' ? 'Default Version: 1\r\n' : 'Default Version: 2\r\n' };
      if (cmd === 'reg' && args[1]?.endsWith('CurrentVersion') && args[1].includes('Windows NT'))
        return { code: 0, stdout: `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\r\n    CurrentBuild    REG_SZ    ${f.build}\r\n    UBR    REG_DWORD    0x1a\r\n    EditionID    REG_SZ    Professional\r\n    DisplayVersion    REG_SZ    ${f.build >= 22000 ? '24H2' : '1909'}\r\n` };
      if (cmd === 'reg' && args[1]?.includes('Policies\\WSL')) return f.allowWsl === undefined ? { code: 1, stdout: '' } : { code: 0, stdout: `    AllowWSL    REG_DWORD    0x${f.allowWsl}\r\n` };
      if (cmd === 'reg' && /RebootPending|RebootRequired/.test(args[1] ?? '')) return { code: f.rebootPending ? 0 : 1, stdout: '' };
      const isPowerShell = /(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/i.test(cmd);
      if (/(?:^|[\\/])powershell(?:\.exe)?$/i.test(cmd) && /Win32_Processor/.test(args.join(' '))) return { code: 0, stdout: `${f.firmware ?? true ? 'True' : 'False'}|${f.hypervisor ? 'True' : 'False'}|${f.model ?? 'Surface Laptop 5'}` };
      if (isPowerShell && !/(?:^|[\\/])powershell(?:\.exe)?$/i.test(cmd) && /Win32_Processor/.test(args.join(' '))) return { code: 0, stdout: `${f.firmware ?? true ? 'True' : 'False'}|${f.hypervisor ? 'True' : 'False'}|${f.model ?? 'Surface Laptop 5'}` };
      if (/(?:^|[\\/])powershell(?:\.exe)?$/i.test(cmd) && /Get-PSDrive/.test(args.join(' '))) return { code: 0, stdout: String(Math.round((f.freeGb ?? 120) * 1024 ** 3)) };
      if (isPowerShell && !/(?:^|[\\/])powershell(?:\.exe)?$/i.test(cmd) && /Get-PSDrive/.test(args.join(' '))) return { code: 0, stdout: String(Math.round((f.freeGb ?? 120) * 1024 ** 3)) };
      if (cmd === 'where') return { code: 1, stdout: '' };
      return null;
    },
  };
}
async function doctor(args: string[], probe: OnboardingDeps, extra: Record<string, unknown> = {}): Promise<string[]> {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v: string) => { lines.push(v); } }, err: { error: () => {} }, setExitCode: () => {}, onboardingDeps: probe,
    onboardingFixRunner: () => ({ code: 0, output: '' }), ...extra } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--wsl', ...args]);
  return lines;
}
type Row = { id: string; status: string; value: string; fix?: string; human?: string; admin?: boolean; precheck?: { ok: boolean; items: { id: string; ok: boolean | null; open?: string }[] } };
const report = async (probe: OnboardingDeps) => JSON.parse((await doctor(['--onboarding', '--json'], probe)).join('\n')) as { env: Row[]; todo: number; tools: { tool: string; status: string }[] };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ONBOARD-WSL-PRECHECK-ADD-LATER',
    title: 'Preconditions missing → WSL «can be added later» with what to do · not a to-do · native rows still complete',
    async run(ctx) {
      const old = await report(windows({ build: 18363, wsl: 'none' }));
      const wsl = old.env.find((e) => e.id === 'wsl')!;
      assert.equal(wsl.status, 'info', 'not a failure, not a to-do');
      assert.match(wsl.value, /can be added later/); assert.doesNotMatch(wsl.value, /fail/i);
      const build = wsl.precheck!.items.find((i) => i.id === 'build')!;
      assert.equal(build.ok, false); assert.equal(build.open, 'ms-settings:windowsupdate', 'a Windows Update button');
      assert.match(wsl.human ?? '', /19041/);
      assert.ok(!wsl.fix, 'nothing to elevate while a precondition is missing');
      const blocked = (await report(windows({ build: 26100, allowWsl: 0, wsl: 'none' }))).env.find((e) => e.id === 'wsl')!;
      assert.equal(blocked.precheck!.items.find((i) => i.id === 'policy')!.ok, false); assert.match(blocked.human ?? '', /IT team/);
      const novirt = (await report(windows({ build: 26100, firmware: false, wsl: 'none' }))).env.find((e) => e.id === 'wsl')!;
      assert.match(novirt.human ?? '', /BIOS\/UEFI/);
      const vm = (await report(windows({ build: 26100, firmware: false, model: 'Virtual Machine', wsl: 'none' }))).env.find((e) => e.id === 'wsl')!;
      assert.match(vm.human ?? '', /nested virtualization/);
      // a running hypervisor reports firmware virtualization False — still fine
      const hv = (await report(windows({ build: 26100, firmware: false, hypervisor: true, wsl: 'none' }))).env.find((e) => e.id === 'wsl')!;
      assert.equal(hv.status, 'fixable');
      ctx.recorder.event('onboarding.wsl.add-later', { build: build.ok, policy: false });
      return { ok: true };
    },
  },
  {
    id: 'ONBOARD-WSL-PRECHECK-ADD-LATER-2',
    title: 'Preconditions hold → WSL is one approval · a WSL 1 default gets set to 2',
    async run(ctx) {
      const r = await report(windows({ build: 26100, wsl: 'none' }));
      const wsl = r.env.find((e) => e.id === 'wsl')!;
      assert.equal(wsl.status, 'fixable'); assert.equal(wsl.admin, true); assert.equal(wsl.precheck!.ok, true);
      const v1 = (await report(windows({ build: 26100, wsl: 'v1' }))).env.find((e) => e.id === 'wsl')!;
      assert.equal(v1.fix, 'wsl --set-default-version 2'); assert.ok(!v1.admin);
      const v2 = (await report(windows({ build: 26100, wsl: 'empty' }))).env.find((e) => e.id === 'wsl')!;
      assert.equal(v2.fix, 'wsl --install -d Ubuntu --no-launch'); assert.ok(!v2.admin, 'the distribution installs for the person, not the administrator');
      ctx.recorder.event('onboarding.wsl.ready', { admin: true });
      return { ok: true };
    },
  },
  {
    id: 'ONBOARD-ELEVATE-ONCE',
    title: '--fix --yes --events: every administrator line in ONE elevated run · waiting → approved → restart resume',
    async run(ctx) {
      const calls: string[][] = [];
      const runner: AdminRunner = (lines) => { calls.push(lines); return { approved: true, codes: lines.map(() => 0), restartNeeded: true }; };
      const out = await doctor(['--onboarding', '--fix', '--yes', '--events'], windows({ build: 26100, wsl: 'none' }), { onboardingAdminRunner: runner });
      const events = out.map((l) => JSON.parse(l) as { t: string; status?: string; id?: string; resume?: boolean });
      assert.equal(calls.length, 1, 'one approval for every administrator line');
      assert.deepEqual(calls[0], ['wsl --install --no-distribution']);
      const kinds = events.map((e) => `${e.t}:${e.status ?? (e.resume ? 'resume' : '')}`);
      const w = kinds.indexOf('approval:waiting'), a = kinds.indexOf('approval:approved'), rs = kinds.indexOf('restart:resume');
      assert.ok(w >= 0 && a > w && rs > a, `waiting → approved → restart (${kinds.join(' ')})`);
      assert.ok(kinds.every((k, i) => !k.startsWith('step:running') || i < w), 'user-level lines run before the approval');
      assert.equal(events.at(-1)!.t, 'report');
      ctx.recorder.event('onboarding.elevate.once', { calls: calls.length });
      return { ok: true };
    },
  },
  {
    id: 'ONBOARD-ELEVATE-ONCE-2',
    title: 'No pressed → declined, nothing elevated ran, still a fix · remote session → unavailable',
    async run(ctx) {
      const declined = await doctor(['--onboarding', '--fix', '--yes', '--events'], windows({ build: 26100, wsl: 'none' }),
        { onboardingAdminRunner: () => ({ approved: false, codes: [], restartNeeded: false, reason: 'the approval was declined' }) });
      const ev = declined.map((l) => JSON.parse(l) as { t: string; status?: string; report?: { env: Row[] }; approval?: string });
      assert.ok(ev.some((e) => e.t === 'approval' && e.status === 'declined'));
      const last = ev.at(-1)!; assert.equal(last.approval, 'declined');
      assert.equal(last.report!.env.find((e) => e.id === 'wsl')!.status, 'fixable', 'a retry, not a failure');
      const remote = await doctor(['--onboarding', '--fix', '--yes'], windows({ build: 26100, wsl: 'none' }), { onboardingAdminRunner: null });
      assert.ok(remote.some((l) => /not run here/.test(l)), 'unavailable is said in plain words');
      ctx.recorder.event('onboarding.elevate.declined', {});
      return { ok: true };
    },
  },
];
