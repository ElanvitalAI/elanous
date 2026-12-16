import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { addWindowsRust, liveRustRunner, rustRow, type RustHost } from '../../../platform/win-rust.js';
import { planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { buildOnboardingReport, settleOnboardingFixes, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

type Branch = 'gnu' | 'conflict' | 'stale' | 'checksum' | 'clean' | 'existing' | 'download' | 'absent' | 'declined' | 'failed' | 'arm';
export function windows(branch: Branch) {
  const home = 'C:\\Users\\student';
  const bin = home + '\\.cargo\\bin';
  const user: string[] = [];
  const approvals: string[][] = [];
  const accounts: string[] = [];
  const existing = branch === 'existing' || branch === 'gnu';
  let installed = branch === 'conflict';
  let linker = branch === 'conflict';
  const ok = (stdout: string) => ({ code: 0, stdout });
  const probe: OnboardingDeps = {
    platform: 'win32', home, env: { USERPROFILE: home, LANG: 'en', PROCESSOR_ARCHITECTURE: branch === 'arm' ? 'ARM64' : 'AMD64' },
    exists: p => p === bin + '\\rustup.exe' ? installed || existing : installed && [bin + '\\cargo.exe', bin + '\\rustc.exe'].includes(p),
    run(cmd, args) {
      if (cmd === 'pwsh.exe' && args.at(-1)?.includes('::UserInteractive')) return ok('True');
      if (cmd === 'where' && args[0] === 'winget' && branch !== 'absent') return ok('C:\\winget.exe');
      if (cmd === 'pwsh.exe' && args.at(-1)?.includes("GetEnvironmentVariable('Path','User')")) return ok(installed ? bin + ';C:\\old' : 'C:\\old');
      if (cmd === 'where.exe' && installed && branch !== 'stale') {
        if (branch === 'conflict' && args[0] === 'rustc') return ok('C:\\system\\rustc.exe\r\n' + bin + '\\rustc.exe');
        if (args[0] === 'cargo' || args[0] === 'rustc') return ok(bin + '\\' + args[0] + '.exe');
      }
      if (cmd === bin + '\\rustup.exe') {
        if (args[0] === 'show' && branch === 'gnu') return ok('active toolchain\n----------------\nname: stable-x86_64-pc-windows-gnu\nactive because: default');
        if (args[0] === 'default') return ok(branch === 'gnu' ? 'stable-x86_64-pc-windows-gnu (default)' : 'nightly-x86_64-pc-windows-msvc (default)');
        assert.deepEqual(args, ['run', 'stable-x86_64-pc-windows-msvc', 'rustc', '-V']);
        return installed ? ok('rustc 9.0.0') : null;
      }
      if (cmd === bin + '\\cargo.exe' && installed) {
        assert.deepEqual(args, ['+stable-x86_64-pc-windows-msvc', '-V']);
        return ok('cargo 9.0.0');
      }
      if (cmd === bin + '\\rustc.exe' && installed) {
        if (args.join(' ') === '-V') return ok('rustc 9.0.0');
        assert.equal(args.at(-1), '-vV');
        if (branch === 'gnu' && args.length === 1) return ok('host: x86_64-pc-windows-gnu');
        if (branch === 'gnu') assert.equal(args[0], '+stable-x86_64-pc-windows-msvc');
        return ok('host: x86_64-pc-windows-msvc');
      }
      if (cmd.endsWith('vswhere.exe')) {
        assert.deepEqual(args.slice(0, 4), ['-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64']);
        return ok(linker ? 'C:\\VS' : '');
      }
      return null;
    },
  };
  const rustHost: RustHost = {
    probe,
    run(line) {
      user.push(line);
      assert.match(line, /SetEnvironmentVariable\('Path', .*'User'\)/);
      assert.doesNotMatch(line, /Machine|winget|RunAs/i);
      if (existing) {
        assert.match(line, /toolchain install stable-x86_64-pc-windows-msvc;/);
        assert.doesNotMatch(line, /rustup-init|\$rustup default/);
      } else {
        assert.match(line, /rustup-init\.exe/);
        assert.match(line, /-y --default-toolchain none --default-host x86_64-pc-windows-msvc --profile minimal/);
      }
      if (branch === 'download') return { code: 1, output: 'download failed' };
      if (!existing) {
        assert.doesNotMatch(line, /Get-FileHash/i);
        assert.match(line, /rustup-init\.exe\.sha256.*SHA256\]::Create\(\).*OpenRead\(\$exe\).*ComputeHash\(\$stream\)/);
        assert.match(line, /if \(\$actual -ine \$expected\) \{ \[Console\]::WriteLine\('RUSTUP_SHA256_MISMATCH'\); throw 'SHA256' \}.*& \$exe/);
        if (branch === 'checksum') return { code: 1, output: 'RUSTUP_SHA256_MISMATCH\r\n' };
      }
      accounts.push('rustup:user');
      installed = true;
      const stages = existing ? ['toolchain', 'path'] : ['download', 'sha256', 'rustup-init', 'toolchain', 'path'];
      assert.deepEqual([...line.matchAll(/ELN_RUST_STAGE=([a-z0-9-]+)/g)].map(m => m[1]), stages);
      return { code: 0, output: '', stderr: stages.map(id => 'ELN_RUST_STAGE=' + id).join('\r\n') };
    },
    admin(lines) {
      approvals.push(lines);
      if (lines[0] === 'wsl --install --no-distribution') return { approved: true, codes: [0], restartNeeded: false };
      assert.ok(lines.every(line => !/rustup/i.test(line)));
      if (branch !== 'declined') accounts.push('BuildTools:admin');
      assert.ok(lines.some(line => line.startsWith('winget install Microsoft.VisualStudio.2022.BuildTools') &&
        line.includes('--add Microsoft.VisualStudio.Workload.VCTools --passive --wait')));
      linker = branch !== 'declined' && branch !== 'failed';
      return { approved: branch !== 'declined', codes: lines.map(() => linker ? 0 : 1), restartNeeded: false };
    },
  };
  const deps: DoctorFixDeps & { rustHost: RustHost } = { rustHost, readiness: { platform: 'win32' }, home, configDir: home + '\\test',
    keyNames: [], exists: () => false, readdir: () => [] };
  const row = () => rustRow(probe);
  const fix = () => addWindowsRust(rustHost, () => {});
  return { deps, row, fix, user, approvals, accounts, rustHost };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-RUST',
  title: 'Windows doctor --add rust installs Rust and MSVC with one approval',
  async run(ctx) {
    for (const branch of ['clean', 'gnu', 'conflict', 'stale', 'checksum', 'existing', 'download', 'absent', 'declined', 'failed', 'arm'] as const) {
      const pc = windows(branch);
      assert.ok(!planDoctorFixes(pc.deps).items.some(i => String(i.id) === 'rust'));
      assert.ok(!buildOnboardingReport(pc.rustHost.probe).tools.some(t => t.tool === 'rust'));
      const output: string[] = [];
      let exit = 0;
      const run = liveRustRunner({ ...pc.rustHost.probe.env, PSModulePath: 'pwsh7' }, pc.rustHost.probe.exists,
        (_, args, options) => {
          assert.equal(options.env.PSModulePath, undefined);
          const result = pc.rustHost.run(args.at(-1)!);
          return { status: result.code, stdout: result.output, stderr: result.stderr ?? '' };
        });
      const invoke = async () => {
        const program = new Command().exitOverride();
        registerDoctorCommand(program, {
          onboardingDeps: pc.rustHost.probe, onboardingFixRunner: run, onboardingAdminRunner: pc.rustHost.admin,
          out: { log: line => output.push(line) }, setExitCode: code => { exit = code; },
        });
        await program.parseAsync(['doctor', '--add', 'rust'], { from: 'user' });
      };
      await invoke();
      const row = pc.row();
      assert.equal(exit, ['clean', 'existing', 'stale'].includes(branch) ? 0 : 1);
      if (branch === 'clean') {
        assert.deepEqual(output.filter(line => line.startsWith('id=')), [
          'id=build-tools code=0 reason=ok stderr=-',
          'id=download code=0 reason=ok stderr=-', 'id=sha256 code=0 reason=ok stderr=-',
          'id=rustup-init code=0 reason=ok stderr=-', 'id=toolchain code=0 reason=ok stderr=-',
          'id=path code=0 reason=ok stderr=-', 'id=verify code=0 reason=ok stderr=-',
        ]);
        assert.deepEqual(output.filter(line => !line.startsWith('id=')), ['About 2–3 GB · 10–30 minutes · one administrator approval',
          '[1/3] Installing VS Build Tools C++', '[2/3] Preparing rustup and the Rust toolchain',
          '[3/3] Checking rustc -V, cargo and linker', 'Rust stable 9.0.0 · cargo ok · linker ok']);
      }
      assert.equal(pc.user.length, ['arm', 'conflict'].includes(branch) ? 0 : 1);
      assert.equal(pc.approvals.length, ['arm', 'absent', 'conflict'].includes(branch) ? 0 : 1);
      assert.deepEqual(pc.accounts, ['arm', 'conflict'].includes(branch) ? [] :
        ['download', 'checksum'].includes(branch) ? ['BuildTools:admin'] :
        ['declined', 'absent'].includes(branch) ? ['rustup:user'] : ['BuildTools:admin', 'rustup:user']);
      if (branch === 'conflict') {
        assert.equal(row.status, 'human');
        assert.equal(row.human, 'Conflict: C:\\system\\rustc.exe resolves first');
      } else if (branch === 'stale') {
        assert.equal(row.status, 'human');
        assert.equal(row.human, 'Open a new terminal');
      } else if (branch === 'checksum') {
        assert.match(output.at(-1)!, /SHA-256 mismatch/);
      } else if (branch === 'clean' || branch === 'existing' || branch === 'gnu') {
        assert.equal(row.status, branch === 'gnu' ? 'human' : 'ok');
        if (branch === 'gnu') assert.equal(row.human, 'MSVC toolchain ready · default is GNU — rustup default stable-x86_64-pc-windows-msvc or cargo +stable-x86_64-pc-windows-msvc build');
        assert.equal(row.summary, branch === 'gnu' ? 'Rust stable 9.0.0 · cargo +stable-x86_64-pc-windows-msvc ok · linker ok' : 'Rust stable 9.0.0 · cargo ok · linker ok');
        await invoke();
        assert.equal(pc.user.length, 1);
        assert.equal(pc.approvals.length, 1);
      } else if (branch === 'arm') {
        assert.equal(row.status, 'human');
        assert.match(row.human!, /ARM64/);
      } else {
        assert.equal(row.status, 'fixable');
        assert.equal(row.installed, branch !== 'download');
        if (branch !== 'download') {
          assert.match(row.summary!, /linker required/);
          assert.match(row.human!, /Rust installed.*elanous doctor --add rust/);
        }
      }
      ctx.recorder.event('doctor.rust', { branch, status: row.status, user: pc.user.length, approvals: pc.approvals.length, accounts: pc.accounts, admin: pc.approvals.flat() });
    }
    const pc = windows('clean');
    const { probe, admin } = pc.rustHost;
    // WSL is an explicit extra request in this branch only.
    const withWsl = { ...probe, wsl: true };
    const fixes: string[] = [];
    const { ran } = settleOnboardingFixes(withWsl, line => {
      fixes.push(line);
      return { code: 0, output: '' };
    }, { runAdmin: admin, policy: { tools: [], pathDirs: [] } });
    assert.deepEqual(fixes, ['eln doctor --fix --yes', 'elanous doctor --fix --yes']);
    assert.deepEqual(ran.filter(step => !step.admin).map(step => step.id), ['python', 'node']);
    assert.equal(pc.approvals.length, 1);
    assert.equal(pc.approvals[0]?.[0], 'wsl --install --no-distribution');
    assert.equal(pc.approvals[0]?.length, 1);
    assert.deepEqual(pc.user, []);
    assert.deepEqual(pc.accounts, []);
    return { ok: true };
  },
}];
