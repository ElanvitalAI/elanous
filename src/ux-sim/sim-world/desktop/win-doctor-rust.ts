import assert from 'node:assert/strict';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { addWindowsRust, liveRustRunner, rustRow, type RustHost } from '../../../platform/win-rust.js';
import { planDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { buildOnboardingReport, settleOnboardingFixes, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import { createRegistryBackend } from '../../../nexus/webterm/pty.js';
import { skippedRelativeLine, userPathRefresh } from '../../../platform/win-user-path.js';
import type { PtyHandle, StartOpts } from '../../../pty-shell/registry.js';
import type { SimWorldScenario } from '../types.js';

type Branch = 'gnu' | 'conflict' | 'stale' | 'checksum' | 'clean' | 'existing' | 'download' | 'absent' | 'declined' | 'failed' | 'arm';
export function windows(branch: Branch, opts: { home?: string; lang?: string; failAdmin?: boolean } = {}) {
  const home = opts.home ?? 'C:\\Users\\student';
  const bin = home + '\\.cargo\\bin';
  const user: string[] = [];
  const machine = { path: 'C:\\Windows\\system32;C:\\MachineTools' };
  const approvals: string[][] = [];
  const accounts: string[] = [];
  const existing = branch === 'existing' || branch === 'gnu';
  let installed = branch === 'conflict';
  let linker = branch === 'conflict';
  const ok = (stdout: string) => ({ code: 0, stdout });
  // HKCU\Environment Path as Windows stores it: raw text ⊕ value kind. GetEnvironmentVariable('Path','User') expands only REG_EXPAND_SZ.
  const registry: { keyExists: boolean; kind: 'ExpandString' | 'String'; raw: string | null; writes: number; broadcasts: number } =
    { keyExists: true, kind: 'ExpandString', raw: installed ? bin + ';C:\\old' : 'C:\\old', writes: 0, broadcasts: 0 };
  const vars: Record<string, string> = { USERPROFILE: home, LOCALAPPDATA: home + '\\AppData\\Local' };
  const userView = () => registry.kind === 'ExpandString'
    ? (registry.raw ?? '').replace(/%([^%]+)%/g, (all, name: string) => vars[name.toUpperCase()] ?? all) : registry.raw ?? '';
  const registryDoor = (script: string, env?: Readonly<Record<string, string | undefined>>) => {
    if (script.includes("GetValue('Path', $null, 'DoNotExpandEnvironmentNames')")) {
      // OpenSubKey('Environment') is $null on a profile without the key.
      if (!registry.keyExists) return script.includes('if ($null -eq $key) { exit 0 }') ? ok('') : { code: 1, stdout: '' };
      if (registry.raw === null) return ok('');
      return ok(script.includes("GetValueKind('Path')") ? registry.kind + '\n' + registry.raw : registry.raw);
    }
    if (script.includes("SetValue('Path', $env:ELANOUS_WIN_NODE_USER_PATH")) {
      if (script.includes('LocalMachine')) {
        machine.path = env?.ELANOUS_WIN_NODE_USER_PATH ?? '';
        return ok('');
      }
      if (script.includes("CreateSubKey('Environment')")) registry.keyExists = true;
      else if (!registry.keyExists) return { code: 1, stdout: '' };
      registry.raw = env?.ELANOUS_WIN_NODE_USER_PATH ?? '';
      registry.kind = script.includes('$env:ELANOUS_WIN_NODE_USER_PATH_KIND') && env?.ELANOUS_WIN_NODE_USER_PATH_KIND === 'String' ? 'String' : 'ExpandString';
      registry.writes++;
      return ok('');
    }
    if (script.includes('SendMessageTimeout') && script.includes('"Environment"')) { registry.broadcasts++; return ok(''); }
    return undefined;
  };
  // The pre-fix script (#46923) rewrote the whole value through .NET: REG_SZ, every %VAR% already expanded.
  const legacyWrite = (line: string) => {
    if (!/SetEnvironmentVariable\('Path', .*'User'\)/.test(line)) return;
    const rest = userView().split(';').filter(e => e && e.replace(/\\+$/, '').toLowerCase() !== bin.toLowerCase());
    Object.assign(registry, { raw: [bin, ...rest].join(';'), kind: 'String', writes: registry.writes + 1 });
  };
  const probe: OnboardingDeps = {
    platform: 'win32', home, env: { USERPROFILE: home, LANG: opts.lang ?? 'en', PROCESSOR_ARCHITECTURE: branch === 'arm' ? 'ARM64' : 'AMD64' },
    exists: p => p === bin + '\\rustup.exe' ? installed || existing : installed && [bin + '\\cargo.exe', bin + '\\rustc.exe'].includes(p),
    run(cmd, args, env) {
      const door = /powershell|pwsh/i.test(cmd) ? registryDoor(args.at(-1) ?? '', env) : undefined;
      if (door) return door;
      if (cmd === 'pwsh.exe' && args.at(-1)?.includes('::UserInteractive')) return ok('True');
      if (cmd === 'where' && args[0] === 'winget' && branch !== 'absent') return ok('C:\\winget.exe');
      if (cmd === 'pwsh.exe' && args.at(-1)?.includes("GetEnvironmentVariable('Path','User')")) return ok(userView());
      if (cmd === 'where.exe' && installed && branch !== 'stale') {
        if (branch === 'conflict' && args[0] === 'rustc') return ok('C:\\system\\rustc.exe\r\n' + bin + '\\rustc.exe');
        if (args[0] === 'cargo' || args[0] === 'rustc') return ok(bin + '\\' + args[0] + '.exe');
      }
      if (cmd === bin + '\\rustup.exe') {
        if (args[0] === 'toolchain' && args[1] === 'list') return ok(installed ? 'stable-x86_64-pc-windows-msvc' : 'nightly-x86_64-pc-windows-msvc');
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
      assert.match(line, /ELN_RUST_STAGE=path/);
      assert.doesNotMatch(line, /Machine|winget|RunAs/i);
      // PATH-only repair: the toolchain is fine, only the user PATH entry is missing.
      if (installed && !/ELN_RUST_STAGE=(?!path)/.test(line)) {
        legacyWrite(line);
        return { code: 0, output: '', stderr: 'ELN_RUST_STAGE=path' };
      }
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
      legacyWrite(line);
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
      linker = branch !== 'declined' && branch !== 'failed' && !opts.failAdmin;
      return { approved: branch !== 'declined', codes: lines.map(() => linker ? 0 : 1), restartNeeded: false };
    },
  };
  const deps: DoctorFixDeps & { rustHost: RustHost } = { rustHost, readiness: { platform: 'win32' }, home, configDir: home + '\\test',
    keyNames: [], exists: () => false, readdir: () => [] };
  const row = () => rustRow(probe);
  const fix = () => addWindowsRust(rustHost, () => {});
  return { deps, row, fix, user, approvals, accounts, rustHost, registry, machine };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DOCTOR-RUST',
  title: 'Windows doctor --add rust installs Rust and MSVC with one approval',
  async run(ctx) {
    // C1/E1/U1: the shipped onboarding verb, not a shadow renderer, reports an optional, non-executable Rust row.
    const emptyPc = windows('clean');
    const base = emptyPc.rustHost.probe;
    const absent: OnboardingDeps = { ...base, run(cmd, args, env) {
      const result = base.run(cmd, args, env);
      return result ?? (/^where(?:\.exe)?$/i.test(cmd) ? { code: 1, stdout: '' } : null);
    } };
    const entry = async (probe: OnboardingDeps, ...args: string[]) => {
      const lines: string[] = []; let exit = 0;
      const program = new Command().exitOverride();
      registerDoctorCommand(program, { onboardingDeps: probe, out: { log: line => lines.push(line) },
        err: { error: line => assert.fail(line) }, setExitCode: code => { exit = code; } });
      await program.parseAsync(['doctor', '--onboarding', '--json', ...args], { from: 'user' });
      return { report: JSON.parse(lines.join('\n')), exit };
    };
    const first = await entry(absent);
    const firstRows = first.report.tools.filter((t: { tool: string }) => t.tool === 'rust');
    assert.equal(firstRows.length, 1);
    assert.equal(firstRows[0].summary, 'Rust missing · elanous doctor --add rust');
    assert.equal(firstRows[0].optional, true);
    assert.equal(firstRows[0].fix, undefined);
    assert.equal(first.exit, 0);
    assert.equal(first.report.todo, [...first.report.env.filter((e: { id: string }) => e.id !== 'native-ready'), ...first.report.tools]
      .filter((r: { optional?: boolean; status: string }) => !r.optional && ['fixable', 'human', 'manual', 'missing'].includes(r.status)).length);
    const plan = planDoctorFixes(emptyPc.deps);
    assert.ok(!JSON.stringify(plan).match(/rust|build.?tools|visual studio/i));
    assert.deepEqual(emptyPc.user, []);
    assert.deepEqual(emptyPc.approvals, []);
    const plain = async (...args: string[]) => {
      const lines: string[] = []; let exit = 0;
      const program = new Command().exitOverride();
      registerDoctorCommand(program, { ...emptyPc.deps, platform: 'win32', onboardingDeps: absent,
        localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
        probeSubscriptionBrains: async () => [],
        probeNodeLts: async () => ({ installed: null, latestLts: null, minimumMajor: 0, outdated: false, install: null }),
        out: { log: line => lines.push(line) }, err: { error: line => assert.fail(line) }, setExitCode: code => { exit = code; } });
      await program.parseAsync(['doctor', '--json', ...args], { from: 'user' });
      return { output: JSON.parse(lines.join('\n')), exit };
    };
    const normal = await plain();
    assert.equal(normal.output.rust.summary, 'Rust missing · elanous doctor --add rust');
    assert.equal(normal.output.rust.optional, true);
    const fixed = await plain('--fix');
    assert.equal(fixed.exit, normal.exit);
    assert.doesNotMatch(JSON.stringify(fixed.output.plan), /rust|build.?tools|visual studio/i);
    assert.deepEqual(emptyPc.user, []);
    assert.deepEqual(emptyPc.approvals, []);
    emptyPc.fix();
    const installed = await entry(absent);
    assert.equal(installed.report.tools.find((t: { tool: string }) => t.tool === 'rust').summary, 'Rust stable 9.0.0');
    const failing = (kind: 'rustup' | 'vswhere' | 'spawn'): OnboardingDeps => ({ ...absent,
      exists: p => kind === 'vswhere' && p.endsWith('vswhere.exe') ? true : absent.exists(p),
      run(cmd, args, env) {
        if (kind === 'spawn' && cmd.endsWith('rustup.exe') && args[0] === 'toolchain') return null;
        if (kind === 'rustup' && cmd.endsWith('rustup.exe') && args[0] === 'toolchain') return { code: 1, stdout: '' };
        if (kind === 'vswhere' && cmd.endsWith('vswhere.exe')) return { code: 1, stdout: '' };
        return absent.run(cmd, args, env);
      } });
    for (const kind of ['spawn', 'rustup', 'vswhere'] as const) {
      const result = await entry(failing(kind));
      assert.equal(result.report.tools.find((t: { tool: string }) => t.tool === 'rust').summary, 'Rust not measured');
    }
    const noLinker = { ...absent, run: (cmd: string, args: string[], env?: Parameters<OnboardingDeps['run']>[2]) =>
      cmd.endsWith('vswhere.exe') ? { code: 0, stdout: '' } : absent.run(cmd, args, env) };
    assert.equal((await entry(noLinker)).report.tools.find((t: { tool: string }) => t.tool === 'rust').summary,
      'Rust is installed, the linker is needed · elanous doctor --add rust');
    for (const toolchain of ['stable-x86_64-pc-windows-gnu', 'nightly-x86_64-pc-windows-msvc']) {
      const other = { ...absent, run: (cmd: string, args: string[], env?: Parameters<OnboardingDeps['run']>[2]) =>
        cmd.endsWith('rustup.exe') && args[0] === 'toolchain' ? { code: 0, stdout: `${toolchain} (default)` } : absent.run(cmd, args, env) };
      assert.equal((await entry(other)).report.tools.find((t: { tool: string }) => t.tool === 'rust').summary,
        `Rust installed: ${toolchain} (default) · stable MSVC toolchain missing · elanous doctor --add rust`);
    }
    for (const platform of ['darwin', 'linux'] as const) {
      const report = buildOnboardingReport({ ...absent, platform, procVersion: () => 'Linux' });
      assert.equal(report.tools.filter(t => t.tool === 'rust').length, 0);
    }
    const wsl = await entry({ ...absent, platform: 'linux', procVersion: () => 'Microsoft WSL2', run: () => null });
    const wslRust = wsl.report.tools.filter((t: { tool: string }) => t.tool === 'rust');
    assert.equal(wslRust.length, 1);
    assert.equal(wslRust[0].side, 'wsl');
    assert.equal(wslRust[0].status, 'fixable');
    assert.equal(wslRust[0].fix, '/usr/local/bin/elanous-wsl-base-tools');
    for (const branch of ['clean', 'gnu', 'conflict', 'stale', 'checksum', 'existing', 'download', 'absent', 'declined', 'failed', 'arm'] as const) {
      const pc = windows(branch);
      const machinePathBefore = pc.machine.path;
      if (branch === 'clean') pc.registry.raw = '%USERPROFILE%\\bin;C:\\old';
      assert.ok(!planDoctorFixes(pc.deps).items.some(i => String(i.id) === 'rust'));
      const rustRows = buildOnboardingReport(pc.rustHost.probe).tools.filter(t => t.tool === 'rust');
      assert.equal(rustRows.length, 1);
      assert.equal(rustRows[0]!.optional, true);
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
      assert.equal(pc.machine.path, machinePathBefore, `${branch}: machine PATH must not change`);
      if (branch === 'download') assert.match(output.at(-1)!, /id=download code=1 reason=download_failed/);
      if (branch === 'absent') assert.match(output.at(-1)!, /id=build-tools code=1 reason=winget_missing/);
      if (branch === 'declined') assert.match(output.at(-1)!, /id=build-tools code=1 reason=approval_failed/);
      if (branch === 'failed') assert.match(output.at(-1)!, /id=build-tools code=1 reason=install_failed/);
      if (branch === 'clean') {
        // #46923: the shipped CLI must retain raw expandable entries and their registry kind.
        assert.equal(pc.registry.kind, 'ExpandString');
        assert.equal(pc.registry.raw, 'C:\\Users\\student\\.cargo\\bin;%USERPROFILE%\\bin;C:\\old');
        assert.equal(pc.registry.writes, 1);
      }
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
    // A failed linker install must not mask the simultaneous rustup download failure.
    const both = windows('download', { failAdmin: true });
    const bothOutput: string[] = [];
    const bothProgram = new Command().exitOverride();
    registerDoctorCommand(bothProgram, {
      onboardingDeps: both.rustHost.probe, onboardingFixRunner: both.rustHost.run,
      onboardingAdminRunner: both.rustHost.admin, out: { log: line => bothOutput.push(line) }, setExitCode: () => {},
    });
    await bothProgram.parseAsync(['doctor', '--add', 'rust', '--json'], { from: 'user' });
    const bothResult = JSON.parse(bothOutput.at(-1)!);
    assert.equal(bothResult.firstFailure?.id, 'download', 'download failure must take priority over Build Tools');
    assert.equal(bothResult.firstFailure?.reason, 'download_failed', 'download failure must be disclosed');
    assert.ok(bothResult.steps.some((step: { id: string; reason: string }) => step.id === 'build-tools' && step.reason === 'install_failed'));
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
}, {
  id: 'WIN-RUST-PATH-REFRESH',
  title: 'After doctor --add rust a stale terminal learns where cargo is, and the next app terminal finds it',
  async run(ctx) {
    // ① doctor: cargo installed but not on this process PATH → new-terminal notice with the absolute cargo path.
    const cases = [
      { branch: 'stale', lang: 'en', home: 'C:\\Users\\student',
        human: 'Open a new terminal to use cargo · in this window run C:\\Users\\student\\.cargo\\bin\\cargo.exe' },
      { branch: 'stale', lang: 'ko_KR.UTF-8', home: 'C:\\Users\\student',
        human: '새 터미널을 열어야 cargo 를 쓸 수 있습니다 · 지금 창에서는 C:\\Users\\student\\.cargo\\bin\\cargo.exe' },
      // A profile folder with a space is quoted so the line can be pasted as is.
      { branch: 'stale', lang: 'en', home: 'C:\\Users\\Jo Doe',
        human: 'Open a new terminal to use cargo · in this window run & "C:\\Users\\Jo Doe\\.cargo\\bin\\cargo.exe"' }, // PowerShell: a bare quoted path is only a string — `&` runs it
      // cargo already resolves in this process → no notice at all.
      { branch: 'clean', lang: 'en', home: 'C:\\Users\\student', human: undefined },
    ] as const;
    for (const c of cases) {
      const pc = windows(c.branch, { lang: c.lang, home: c.home });
      const lines: string[] = [];
      let exit = 0;
      const program = new Command().exitOverride();
      registerDoctorCommand(program, {
        onboardingDeps: pc.rustHost.probe, onboardingFixRunner: pc.rustHost.run, onboardingAdminRunner: pc.rustHost.admin,
        out: { log: line => lines.push(line) }, setExitCode: code => { exit = code; },
      });
      await program.parseAsync(['doctor', '--add', 'rust', '--json'], { from: 'user' });
      assert.equal(exit, 0);
      const report = JSON.parse(lines.at(-1)!);
      assert.equal(report.status, 'ok');
      assert.equal(report.human, c.human);
      assert.equal(report.restartRequired, c.human ? true : undefined);
      assert.equal(report.cargoPath, c.human ? c.home + '\\.cargo\\bin\\cargo.exe' : undefined);
      ctx.recorder.event('doctor.rust.notice', { branch: c.branch, lang: c.lang, spaced: c.home.includes(' '), notice: !!c.human });
    }

    // ② app terminal: the nexus started before the install; the next webterm session re-reads HKCU\Environment Path.
    const pc = windows('stale');
    pc.fix();
    const bin = 'C:\\Users\\student\\.cargo\\bin';
    const registryUserPath = () => pc.rustHost.probe.run('pwsh.exe', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('Path','User')"])?.stdout ?? null;
    assert.equal(registryUserPath(), bin + ';C:\\old');
    const open = (platform: NodeJS.Platform, env: Record<string, string>, read: () => string | null) => {
      let spawned: StartOpts | undefined;
      let reads = 0;
      createRegistryBackend({ shell: 'C:\\tools\\pwsh.exe', shellArgs: ['-NoLogo'], cwd: 'C:\\work' }, {
        startPty(opts) { spawned = opts; return { id: 'webterm_00000001' } as PtyHandle; },
        onPtyEvent: () => () => {},
        userPath: { platform, env, readUserPath: () => { reads++; return read(); } },
      });
      return { env: spawned!.env!, reads };
    };
    const stale = { Path: 'C:\\Windows\\system32;C:\\old', SystemRoot: 'C:\\Windows' };
    const fresh = open('win32', stale, registryUserPath);
    assert.equal(fresh.env.Path, 'C:\\Windows\\system32;C:\\old;' + bin);
    assert.equal(Object.keys(fresh.env).filter(k => k.toLowerCase() === 'path').length, 1);
    assert.equal(fresh.env.TERM, 'xterm-256color');
    // Edges: already on PATH (trailing backslash) · registry unreadable · not Windows.
    const present = open('win32', { Path: bin + '\\;C:\\old' }, registryUserPath);
    assert.equal(present.env.Path, undefined);
    const unreadable = open('win32', stale, () => null);
    assert.equal(unreadable.env.Path, undefined);
    // Relative user-PATH entries (`.` · `.\\bin` · `bin`) are never lifted (cwd hijack · OP 12-17 #47506 r1) — absolute ones still are.
    const withRelative = () => `.;.\\bin;bin;${bin};C:\\old`;
    const relative = open('win32', stale, withRelative);
    assert.equal(relative.env.Path, 'C:\\Windows\\system32;C:\\old;' + bin);
    const relRefresh = userPathRefresh(stale, { platform: 'win32', env: stale, readUserPath: withRelative });
    assert.deepEqual(relRefresh.skippedRelative, ['.', '.\\bin', 'bin']);
    assert.match(skippedRelativeLine(relRefresh.skippedRelative) ?? '', /^상대 경로 PATH 항목 3개를 올리지 않았습니다/);
    const posix = open('darwin', stale, registryUserPath);
    assert.equal(posix.reads, 0);
    assert.equal(posix.env.Path, undefined);
    ctx.recorder.event('webterm.user-path', { refreshed: fresh.env.Path, present: present.env.Path ?? null, reads: posix.reads });
    return { ok: true };
  },
}];
