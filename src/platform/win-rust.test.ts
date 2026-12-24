import { Command } from 'commander';
import { registerDoctorCommand } from '../cli/doctor-cli.js';
import { expect, test } from 'bun:test';
import { buildOnboardingReport, type OnboardingDeps } from '../cli/doctor-onboarding.js';
import { planDoctorFixes } from '../cli/doctor-fix.js';
import { windows } from '../ux-sim/sim-world/desktop/win-doctor-rust.js';
import { addWindowsRust, liveRustRunner, rustPolicy, rustRow, type RustHost } from './win-rust.js';

const empty: OnboardingDeps = {
  platform: 'win32', home: 'C:\\Users\\student', env: { PROCESSOR_ARCHITECTURE: 'AMD64' },
  exists: () => false, run: () => null,
};

test('native onboarding has one optional Rust row before and after installation', () => {
  const pc = windows('clean');
  for (const probe of [empty, pc.rustHost.probe]) {
    const rows = buildOnboardingReport(probe).tools.filter(t => t.tool === 'rust');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.optional).toBe(true);
    expect(rows[0]?.fix).toBeUndefined();
    if (probe === empty) pc.fix();
  }
});

test('default fix plan has no Rust prescription', () => {
  const pc = windows('clean');
  expect(planDoctorFixes(pc.deps).items.map(i => i.id)).not.toContain('rust');
});

test('one user install and one elevated workload, then no reinstalls', () => {
  const pc = windows('clean');
  expect(pc.fix().status).toBe('ok');
  expect(pc.row().status).toBe('ok');
  expect(pc.fix().status).toBe('ok');
  expect(pc.user).toHaveLength(1);
  expect(pc.accounts).toEqual(['BuildTools:admin', 'rustup:user']);
  expect(pc.approvals).toHaveLength(1);
});

for (const branch of ['absent', 'declined', 'failed'] as const) {
  test(`Build Tools ${branch} retains a retry and the installed compiler`, () => {
    const pc = windows(branch);
    const row = pc.fix();
    expect(pc.user[0]).toContain("RUSTUP_INIT_SKIP_MSVC_CHECK='yes'");
    expect(row.summary).toContain('linker required');
    expect(row.human).toMatch(/Rust installed.*elanous doctor --add rust/);
    expect(pc.row().status).toBe('fixable');
    if (branch === 'absent') expect(pc.row().human).toContain('winget');
  });
}

test('the ledger floor controls the update decision', () => {
  const pc = windows('existing');
  pc.fix();
  const policy = rustPolicy('dev_toolchains: { rust: { channel: stable, min_version: "10.0.0", windows_target: x86_64-pc-windows-msvc } }');
  expect(rustRow(pc.rustHost.probe, policy).fix).toContain('toolchain install stable');
  expect(pc.row().fix).toBeUndefined();
});

test('Korean linker retry and unsupported host guidance', () => {
  const pc = windows('failed');
  pc.fix();
  const probe = pc.rustHost.probe;
  const row = rustRow({ ...probe, env: { ...probe.env, LANG: 'ko-KR' } });
  expect(row.summary).toContain('링커 필요');
  expect(row.human).toContain('다시 하기');
  expect(windows('arm').row().human).toContain('ARM64');
});

test('PATH-only repair preserves the toolchain and avoids another approval', () => {
  const pc = windows('clean');
  pc.fix();
  const bin = 'C:\\Users\\student\\.cargo\\bin';
  // The person (or another installer) dropped the entry; the rest of the value is REG_EXPAND_SZ text.
  Object.assign(pc.registry, { raw: '%USERPROFILE%\\bin;C:\\old', kind: 'ExpandString' });
  const before = pc.registry.writes;
  const row = pc.row();
  expect(row.status).toBe('fixable');
  expect(row.fix).toContain('ELN_RUST_STAGE=path');
  expect(row.fix).not.toMatch(/rustup-init|toolchain install|winget|Machine|SetEnvironmentVariable/);
  expect(row.admin).toBeUndefined();
  expect(pc.fix().status).toBe('ok');
  // WIN-RUST-USER-PATH-EXPAND-SZ — one ExpandString write: cargo bin prepended, %USERPROFILE% kept as text.
  expect(pc.registry).toMatchObject({ kind: 'ExpandString', raw: bin + ';%USERPROFILE%\\bin;C:\\old', writes: before + 1 });
  expect(pc.approvals).toHaveLength(1);
});

test('cargo bin anywhere in the user PATH is registered and never rewritten', () => {
  const pc = windows('clean');
  pc.fix();
  Object.assign(pc.registry, { raw: 'C:\\old;%USERPROFILE%\\.Cargo\\Bin\\', kind: 'ExpandString' });
  const writes = pc.registry.writes;
  expect(pc.row().status).toBe('ok');
  expect(pc.fix().status).toBe('ok');
  expect(pc.registry).toMatchObject({ raw: 'C:\\old;%USERPROFILE%\\.Cargo\\Bin\\', writes });
});

test('GNU default gets an explicit MSVC installation without changing the default', () => {
  const pc = windows('gnu');
  expect(pc.row().fix).toContain('toolchain install stable-x86_64-pc-windows-msvc');
  expect(pc.row().fix).not.toContain('$rustup default');
});

test('a system cargo first in the process wins over the user registry', () => {
  const pc = windows('clean');
  pc.fix();
  const probe = pc.rustHost.probe;
  const row = rustRow({ ...probe, env: { ...probe.env, LANG: 'ko' }, run: (cmd, args) =>
    cmd === 'where.exe' && args[0] === 'cargo' ? { code: 0, stdout: 'C:\\other\\cargo.exe\r\nC:\\Users\\student\\.cargo\\bin\\cargo.exe' } : probe.run(cmd, args) });
  expect(row.human).toContain('충돌: C:\\other\\cargo.exe 가 먼저 잡힘');
  expect(row.fix).toBeUndefined();
});

test('a new user install verifies the official digest before running', () => {
  const line = rustRow(empty).fix!;
  expect(line).not.toMatch(/Get-FileHash/i);
  expect(line).toContain('[System.Security.Cryptography.SHA256]::Create()');
  expect(line).toContain('[IO.File]::OpenRead($exe)');
  expect(line).toContain("$actual=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','')");
  expect(line).toMatch(/finally \{ \$stream\.Dispose\(\) \}.*finally \{ \$sha\.Dispose\(\) \}/);
  const guard = "if ($actual -ine $expected) { [Console]::WriteLine('RUSTUP_SHA256_MISMATCH'); throw 'SHA256' }";
  expect(line).toContain(guard);
  expect(line.indexOf('& $exe')).toBeGreaterThan(line.indexOf(guard));
});

test('Rust child starts with default module paths without changing the parent', () => {
  const env = { SystemRoot: 'D:\\OS', PSModulePath: 'pwsh7', psmodulepath: 'custom' };
  const run = liveRustRunner(env, path => path === systemShell, (_, __, options) => {
    expect(Object.keys(options.env)).toEqual(['SystemRoot']);
    expect(options.env.SystemRoot).toBe(env.SystemRoot);
    return { status: 0, stdout: '', stderr: '' };
  });
  expect(run(rustRow(empty).fix!).code).toBe(0);
  expect(env.PSModulePath).toBe('pwsh7');
});

test('WSL reports exclude native Rust', () => {
  const report = buildOnboardingReport({ ...empty, platform: 'linux', procVersion: () => 'Microsoft WSL2' });
  expect(report.side).toBe('wsl');
  // WSL-DEV-TRIO (#46924) prepares Rust inside the distro; the native Windows installer never appears there.
  const rust = report.tools.filter(t => t.tool === 'rust');
  expect(rust.every(t => t.side === 'wsl')).toBe(true);
  expect(rust.some(t => /rustup-init|powershell|winget/i.test(t.fix ?? ''))).toBe(false);
});

test('only an opted-in GNU default can be switched to MSVC', () => {
  const policy = { ...rustPolicy(), replace_gnu_default: true };
  expect(rustRow(windows('gnu').rustHost.probe, policy).fix).toContain('& $rustup default stable-x86_64-pc-windows-msvc');
  expect(rustRow(windows('existing').rustHost.probe, policy).fix).not.toContain('& $rustup default');
});

test('checksum failure survives the recheck without running rustup-init', () => {
  const pc = windows('checksum');
  expect(pc.fix().human).toContain('SHA-256 mismatch');
  expect(pc.accounts).toEqual(['BuildTools:admin']);
  expect(pc.approvals).toHaveLength(1);
});

test('stale shell still batches Build Tools and needs only a terminal refresh', () => {
  const pc = windows('stale');
  pc.fix();
  expect(pc.approvals).toHaveLength(1);
  const probe = pc.rustHost.probe;
  const row = rustRow({ ...probe, env: { ...probe.env, LANG: 'ko' } });
  expect(row.human).toBe('새 터미널 필요');
  expect(row.fix).toBeUndefined();
});

test('even the explicitly selected compiler must report MSVC', () => {
  const pc = windows('gnu');
  pc.fix();
  const probe = pc.rustHost.probe;
  const row = rustRow({ ...probe, run: (cmd, args) => cmd.endsWith('rustc.exe')
    ? { code: 0, stdout: 'host: x86_64-pc-windows-gnu' } : probe.run(cmd, args) });
  expect(row.status).toBe('human');
  expect(row.human).toContain('rustc host');
});

test('preserved GNU default needs a choice even when explicit MSVC works', () => {
  const pc = windows('gnu');
  pc.fix();
  const probe = pc.rustHost.probe;
  const row = rustRow({ ...probe, env: { ...probe.env, LANG: 'ko' } });
  expect(row.status).toBe('human');
  expect(row.human).toBe('MSVC 툴체인 준비됨 · 기본은 GNU — rustup default stable-x86_64-pc-windows-msvc 또는 cargo +stable-x86_64-pc-windows-msvc build');
});

function gnuProject(active: string) {
  const pc = windows('gnu');
  pc.fix();
  const probe = pc.rustHost.probe;
  return rustRow({ ...probe, env: { ...probe.env, LANG: 'ko' }, run(cmd, args) {
    if (cmd.endsWith('rustup.exe') && args[0] === 'show') return { code: 0, stdout:
      'installed toolchains\r\n--------------------\r\nstable-x86_64-pc-windows-msvc (default)\r\n\r\nactive toolchain\r\n----------------\r\n' + active };
    return probe.run(cmd, args);
  } });
}

test('GNU directory override takes precedence over the MSVC default', () => {
  const row = gnuProject("name: stable-x86_64-pc-windows-gnu\r\nactive because: directory override for 'C:\\project'");
  expect(row.status).toBe('human');
  expect(row.human).toContain('이 폴더의 override가 GNU');
  expect(row.human).toContain('rustup override unset');
  expect(row.human).not.toContain('rustup default');
});

test('GNU project file points to the file instead of changing rustup settings', () => {
  const row = gnuProject("stable-x86_64-pc-windows-gnu (overridden by 'C:\\project\\rust-toolchain.toml')");
  expect(row.human).toContain('rust-toolchain.toml');
  expect(row.human).not.toMatch(/rustup (override unset|default)/);
});

test('unrecognized show output preserves the human default hint', () => {
  expect(gnuProject('unknown').human).toContain('rustup default stable-x86_64-pc-windows-msvc');
});

test('missing default_hint or locale keeps the human row usable', () => {
  const pc = windows('gnu');
  pc.fix();
  const probe = pc.rustHost.probe;
  for (const [LANG, hint] of [['ko', ''], ['ko', ', default_hint: {en: English}'], ['en', ', default_hint: {ko: 한국어}']]) {
    const policy = rustPolicy(`dev_toolchains: {rust: {channel: stable, min_version: "1.0.0", windows_target: x86_64-pc-windows-msvc${hint}}}`);
    const row = rustRow({ ...probe, env: { ...probe.env, LANG } }, policy);
    expect(row.status).toBe('human');
    expect(row.human).toContain('cargo +stable-x86_64-pc-windows-msvc build');
  }
});

test('MSVC project override wins over a GNU default on the add path', () => {
  const pc = windows('gnu');
  pc.fix();
  const { probe } = pc.rustHost;
  const row = addWindowsRust({ ...pc.rustHost, probe: { ...probe, run(cmd, args) {
    if (cmd.endsWith('rustc.exe') && args.at(-1) === '-vV') return { code: 0, stdout: 'host: x86_64-pc-windows-msvc' };
    if (args[0] === 'show') return { code: 0, stdout: 'active toolchain\nname: stable-x86_64-pc-windows-msvc\nactive because: directory override' };
    return probe.run(cmd, args);
  } } }, () => {});
  expect(row.status).toBe('ok');
  expect(pc.user).toHaveLength(1);
});

test('Korean menu and estimate precede installation, then rustc -V is checked after elevation', () => {
  const pc = windows('clean');
  const { probe, run, admin } = pc.rustHost;
  const events: string[] = [];
  const policy = rustPolicy();
  expect(policy.menu_command).toBe('doctor.add.rust');
  expect(policy.messages.ko.menu).toBe('Rust 개발 환경 추가');
  addWindowsRust({
    probe: { ...probe, env: { ...probe.env, LANG: 'ko' }, run(cmd, args, env) {
      if (args.slice(-2).join(' ') === 'rustc -V') events.push('rustc -V');
      return probe.run(cmd, args, env);
    } },
    run(line) { events.push('install'); return run(line); },
    admin(lines) { events.push('admin'); return admin!(lines); },
  }, line => events.push(line));
  expect(events[0]).toBe('약 2~3 GB · 10~30분 · 관리자 승인 1회');
  expect(events[1]).toContain('[1/3]');
  expect(events[2]).toBe('admin');
  expect(events).toContain('admin');
  expect(events.at(-2)).toBe('rustc -V');
  expect(events.at(-1)).toContain('id=verify code=0');
});

async function invokeRust(host: RustHost, json = false) {
  const lines: string[] = [];
  let exit = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    onboardingDeps: host.probe, onboardingFixRunner: host.run, onboardingAdminRunner: host.admin,
    out: { log: line => lines.push(line) }, err: { error: line => lines.push(line) },
    setExitCode: code => { exit = code; },
  });
  await program.parseAsync(['doctor', '--add', 'rust', ...(json ? ['--json'] : [])], { from: 'user' });
  return { lines, exit };
}

test('direct verification reports a terminal restart only until cargo is on PATH', async () => {
  for (const branch of ['stale', 'clean'] as const) {
    const { lines, exit } = await invokeRust(windows(branch).rustHost, true);
    expect(exit).toBe(0);
    const report = JSON.parse(lines[0]!);
    expect(report.status).toBe('ok');
    const text = await invokeRust(windows(branch).rustHost);
    if (branch === 'stale') {
      const cargo = 'C:\\Users\\student\\.cargo\\bin\\cargo.exe';
      expect(report).toMatchObject({ human: `Open a new terminal to use cargo · in this window run ${cargo}`, restartRequired: true, cargoPath: cargo });
      expect(text.lines.at(-1)).toContain(`Open a new terminal to use cargo · in this window run ${cargo}`);
    } else {
      expect(report.human).toBeUndefined();
      expect(report.restartRequired).toBeUndefined();
      expect(report.cargoPath).toBeUndefined();
      expect(text.lines.at(-1)).not.toContain('Open a new terminal');
    }
  }
});

for (const id of ['download', 'sha256', 'rustup-init', 'toolchain', 'build-tools', 'verify']) {
  test(`first failure stays on the last line: ${id}`, async () => {
    const host = windows(id === 'build-tools' ? 'failed' : 'clean').rustHost;
    if (id === 'verify') {
      const probe = host.probe;
      host.probe = { ...probe, run: (cmd, args) => cmd.endsWith('rustc.exe') && args[0] === '-V'
        ? { code: 17, stdout: '', stderr: 'compiler failed' } : probe.run(cmd, args) };
    }
    else if (id !== 'build-tools') host.run = () => ({ code: 7, output: '', stderr: `ELN_RUST_STAGE=${id}\r\nprevious\r\ncontext\r\nwarning\r\nfailed C:\\Users\\Private Name\\foo token=hidden\r\n` });
    const { lines, exit } = await invokeRust(host);
    expect(exit).toBe(1);
    expect(lines.at(-1)).toContain(`id=${id} `);
    expect(lines.join(' ')).not.toMatch(/previous|Private|hidden/);
  });
}

test('JSON preserves the failed phase and only masked stderr', async () => {
  const host = windows('clean').rustHost;
  host.run = () => ({ code: 9, output: 'private stdout', stderr: 'ELN_RUST_STAGE=download\nELN_RUST_STAGE=sha256\nfailed /home/student/token Bearer hidden' });
  const { lines, exit } = await invokeRust(host, true);
  expect(exit).toBe(1);
  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toMatch(/student|private|hidden/);
  const report = JSON.parse(lines[0]!);
  expect(report.firstFailure).toMatchObject({ id: 'sha256', code: 9, reason: 'sha256_failed' });
  expect(report.steps).toContainEqual({ id: 'download', code: 0, reason: 'ok', stderr: '' });
  expect(report.firstFailure.stderr).toContain('failed');
});

const systemShell = 'D:\\OS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

test('Rust runner resolves Windows PowerShell from SystemRoot before pwsh', () => {
  const calls: string[] = [];
  for (const present of [true, false]) {
    const run = liveRustRunner({ SystemRoot: 'D:\\OS', PATH: '', Path: 'D:\\tools' },
      path => present && path === systemShell, exe => {
        calls.push(exe);
        return { status: 0, stdout: '', stderr: '' };
      });
    run('powershell -NoProfile -NonInteractive -Command "exit 0"');
  }
  expect(calls).toEqual([systemShell, 'pwsh.exe']);
});

test('ENOENT before any stage reports the executable and no successful user steps', () => {
  const probe = { ...empty, env: { ...empty.env, SystemRoot: 'D:\\OS', SSH_CONNECTION: 'remote' },
    exists: (path: string) => path === systemShell };
  const live = liveRustRunner(probe.env, probe.exists, () => ({
    status: null, stdout: '', stderr: '', error: Object.assign(new Error(), { code: 'ENOENT' }),
  }));
  for (const run of [live, () => ({ code: 1, output: '', stderr: 'ENOENT' })]) {
    const row = addWindowsRust({ probe, run }, () => {});
    expect(row.firstFailure?.reason).toBe('spawn_failed');
    expect(row.firstFailure?.stderr).toBe(systemShell + ' ENOENT');
    expect(row.steps.map(s => [s.id, s.code])).toEqual([['build-tools', 1], ['download', 1], ['verify', 1]]);
  }
});

test('SSH never requests UAC', async () => {
  const pc = windows('clean');
  const probe = pc.rustHost.probe;
  const result = await invokeRust({ ...pc.rustHost, probe: { ...probe, env: { ...probe.env, LANG: 'ko', SSH_CONNECTION: 'remote' } } });
  expect(pc.approvals).toHaveLength(0);
  expect(pc.user).toHaveLength(1);
  expect(result.lines.at(-1)).toContain('cargo ok · 링커 필요');
  expect(result.lines.at(-1)).toContain('관리자 PowerShell에서 elanous doctor --add rust');
});

test('fresh custom cargo bin is probed directly before PATH refresh', async () => {
  const pc = windows('stale');
  const { probe } = pc.rustHost;
  const calls: string[] = [];
  const map = (s: string) => s.replace('D:\\custom', 'C:\\Users\\student\\.cargo');
  const result = await invokeRust({ ...pc.rustHost, probe: { ...probe,
    env: { ...probe.env, CARGO_HOME: 'D:\\custom', RUSTUP_HOME: 'D:\\toolchains' },
    exists: p => probe.exists(map(p)),
    run(cmd, args, env) {
      calls.push(cmd);
      const res = probe.run(map(cmd), args, env);
      return res && { ...res, stdout: res.stdout.replace('C:\\Users\\student\\.cargo', 'D:\\custom') };
    },
  } });
  expect(calls).toContain('D:\\custom\\bin\\rustc.exe');
  expect(result.exit).toBe(0);
});

test('verification preserves the compiler exit code and sanitizes the final diagnostic', async () => {
  const pc = windows('clean');
  const { probe } = pc.rustHost;
  const result = await invokeRust({ ...pc.rustHost, probe: { ...probe, run(cmd, args) {
    if (cmd.endsWith('rustc.exe')) return { code: 17, stdout: '', stderr: 'first\ninvalid C:\\Users\\student\\rust\n' };
    return probe.run(cmd, args);
  } } });
  expect(result.exit).toBe(1);
  expect(result.lines.at(-1)).toContain('id=verify code=17 reason=rustc_failed stderr=invalid [redacted]');
});

test('a noninteractive Windows session without SSH markers skips elevation', async () => {
  const pc = windows('clean');
  const { probe } = pc.rustHost;
  const result = await invokeRust({ ...pc.rustHost, probe: { ...probe, run(cmd, args) {
    if (cmd === 'pwsh.exe' && args.at(-1)?.includes('::UserInteractive')) return { code: 0, stdout: 'False\r\n' };
    return probe.run(cmd, args);
  } } });
  expect(pc.approvals).toHaveLength(0);
  expect(result.exit).toBe(1);
  expect(result.lines.at(-1)).toContain('id=build-tools code=1 reason=no_uac');
});

test('VC tools are confirmed after winget and before rustup-init', () => {
  const pc = windows('clean');
  const { probe, run } = pc.rustHost;
  const events: string[] = [];
  addWindowsRust({ ...pc.rustHost, probe: { ...probe, run(cmd, args) {
    const result = probe.run(cmd, args);
    if (cmd.endsWith('vswhere.exe') && result?.stdout) events.push('VC');
    return result;
  } }, run(line) {
    events.push('init');
    expect(line).not.toContain('RUSTUP_INIT_SKIP_MSVC_CHECK');
    return run(line);
  } }, () => {});
  expect(events.slice(0, 2)).toEqual(['VC', 'init']);
});

test('PS 5.1 warnings with rc 0 still verify the new rustc -V directly', async () => {
  const { probe, run, admin } = windows('stale').rustHost;
  const versions: string[] = [];
  const result = await invokeRust({ admin, probe: { ...probe, run(cmd, args, env) {
    if (cmd.endsWith('rustc.exe') && args.join(' ') === '-V') versions.push(cmd);
    return probe.run(cmd, args, env);
  } }, run(line) {
    expect(line).toMatch(/ErrorActionPreference='Continue'.*& \$exe .*& \$rustup toolchain install.*ErrorActionPreference='Stop'/);
    expect(line).not.toContain('2>&1');
    const r = run(line);
    return { ...r, stderr: r.stderr?.replace('ELN_RUST_STAGE=rustup-init', 'ELN_RUST_STAGE=rustup-init\r\nwarning: missing prerequisites') };
  } });
  expect(result.exit).toBe(0);
  expect(versions).toContain('C:\\Users\\student\\.cargo\\bin\\rustc.exe');
});

test('nonzero init reports its masked stderr tail even when UAC was declined', async () => {
  const host = windows('declined').rustHost;
  host.run = () => ({ code: 7, output: '', stderr: 'ELN_RUST_STAGE=rustup-init\nold\nwarning: missing SDK\nfailed C:\\Users\\private\nexit requested' });
  const result = await invokeRust(host);
  expect(result.exit).toBe(1);
  expect(result.lines.at(-1)).toMatch(/id=rustup-init code=7 .*warning: missing SDK.*failed \[redacted\].*exit requested/);
  expect(result.lines.at(-1)).not.toMatch(/old|private/);
});
