// WIN-ONBOARD-DOCTOR-NATIVE-WSL — the onboarding doctor's rows on each side, from injected probes (no real machine).
import { pwshRuntimeLock, PWSH_RUNTIME_FIX_LINE } from '../platform/win-pwsh-runtime.js';
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { declaredPythonVersion, managedPythonRoot } from '../python/resolve-python.js';
import { Command } from 'commander';
import { applyOnboardingFixes, buildOnboardingReport, expandPath, feedDownloadLine, formatOnboardingReport, liveOnboardingFixRunner, loadOnboardingPolicy, parseWslList, windowsDoctorProbe, windowsDoctorPolicy, windowsRgInstalled, type OnboardingDeps } from './doctor-onboarding.js';
import { doctorPermissionWarnings, planDoctorFixes, applyDoctorFixes, type DoctorFixDeps } from './doctor-fix.js';
import { detectWinNativeNode, installWinNativeNode, type WinNodeInstallDeps } from '../platform/win-node-install.js';
import { checkReadiness } from './doctor-readiness.js';
import { registerDoctorCommand, type DoctorCliDeps } from './doctor-cli.js';

const policy = loadOnboardingPolicy();

function winDeps(files: string[], opts: { wsl?: { code: number; stdout: string } | null; onPath?: Record<string, string>; noWinget?: boolean; userPath?: string } = {}): OnboardingDeps {
  const env = { LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local', APPDATA: 'C:\\Users\\s\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\s', PATH: 'C:\\Windows' };
  return {
    platform: 'win32', env, home: 'C:\\Users\\s', exists: (p) => files.includes(p),
    run: (cmd, args) => {
      if (cmd === 'cmd' && args[1] === 'ver') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.19045.6456]\r\n' };
      if (cmd === 'wsl.exe') return opts.wsl === undefined ? { code: 1, stdout: '' } : opts.wsl;
      if (cmd.endsWith('powershell.exe') && args[2]?.includes("'Path','User'")) return { code: 0, stdout: opts.userPath ?? '' };
      if (cmd === 'where' && args[0] === 'winget') return opts.noWinget ? { code: 1, stdout: '' } : { code: 0, stdout: 'C:\\winget.exe' };
      if (cmd === 'cmd' && args[2]?.endsWith('.cmd')) return { code: 0, stdout: '0.4.11-dev.0 x\n' };
      if (cmd === 'where') { const hit = opts.onPath?.[args[0]!]; return hit ? { code: 0, stdout: `${hit}\r\n` } : { code: 1, stdout: '' }; }
      if (args[0] === '--version') return { code: 0, stdout: 'codex-cli 0.175.0\n' };
      return null;
    },
  };
}

function wslDeps(files: string[], path: string, onPath: Record<string, string> = {}): OnboardingDeps {
  return {
    platform: 'linux', env: { PATH: path }, home: '/home/s', exists: (p) => files.includes(p),
    procVersion: () => 'Linux version 6.18.58.1-microsoft-standard-WSL2 (gcc)',
    run: (cmd, args) => {
      if (cmd === 'sh') { const name = args[1]!.replace('command -v ', ''); return onPath[name] ? { code: 0, stdout: `${onPath[name]}\n` } : { code: 1, stdout: '' }; }
      if (args[0] === '--version') return { code: 0, stdout: cmd.endsWith('agy') ? '1.5.27\n' : '0.1.0\n' };
      return null;
    },
  };
}

describe('doctor --onboarding rows', () => {
  test('policy lists the tools the onboarding needs', () => {
    expect(policy.tools.map((t) => t.id)).toEqual(expect.arrayContaining(['codex-cli', 'codex-desktop', 'claude-desktop', 'claude-code', 'antigravity-cli', 'antigravity-app', 'elanous-cli', 'elanous-desktop']));
  });

  test('clean Windows: nothing installed, WSL absent → every tool row is a fix or a person step, WSL is optional', () => {
    const r = buildOnboardingReport(winDeps([]), policy);
    expect(r.side).toBe('native');
    const wsl = r.env.find((e) => e.id === 'wsl')!;
    expect(wsl).toEqual({ id: 'wsl', status: 'info', value: 'WSL is optional' });
    const requested = buildOnboardingReport({ ...winDeps([]), wsl: true }, policy);
    expect(requested.env.find(e => e.id === 'wsl')).toMatchObject({
      status: 'fixable', fix: 'wsl --install --no-distribution', admin: true,
    });
    for (const t of r.tools) expect(t.installed).toBe(false);
    expect(r.tools.find((t) => t.tool === 'codex-cli')!.fix).toContain('chatgpt.com/codex/install.ps1');
    expect(r.tools.find((t) => t.tool === 'claude-desktop')!.fix).toContain('Anthropic.Claude');
    expect(r.tools.find((t) => t.tool === 'antigravity-app')!.status).toBe('human'); // a person step: «✗ you» (MAC-ONBOARD-FIX-CONVERGE)
    expect(r.env.find(e => e.id === 'python')).toMatchObject({ status: 'fixable', admin: false, fix: 'eln doctor --fix --yes' });
    expect(r.todo).toBe(r.tools.filter(t => !t.optional).length + 1); // Python is required even when WSL is optional.
    expect(requested.todo).toBe(r.todo + 1);
    expect(formatOnboardingReport(r).at(-1)).toContain('To do');
  });

  test('Windows with WSL on but no distribution → only --wsl installs a distribution (no «WSL missing»)', () => {
    const probe = winDeps([], { wsl: { code: 0, stdout: '\uFEFFN\u0000A\u0000M\u0000E\u0000 STATE VERSION\r\n' } });
    expect(buildOnboardingReport(probe, policy).env.find(e => e.id === 'wsl'))
      .toEqual({ id: 'wsl', status: 'info', value: 'WSL is optional' });
    const r = buildOnboardingReport({ ...probe, wsl: true }, policy);
    const wsl = r.env.find((e) => e.id === 'wsl')!;
    expect(wsl.value).toContain('no Linux distribution');
    expect(wsl.fix).toContain('-d Ubuntu');
  });

  test('Windows codex installed by the official installer but not signed in → person step names device login', () => {
    const codex = 'C:\\Users\\s\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
    const r = buildOnboardingReport(winDeps([codex], { onPath: { codex } }), policy);
    const row = r.tools.find((t) => t.tool === 'codex-cli')!;
    expect(row).toMatchObject({ installed: true, onPath: true, version: 'codex-cli 0.175.0', signedIn: false, status: 'human' });
    expect(row.human).toContain('codex login');
  });

  test('WSL: agy installed in ~/.local/bin off PATH → installed, off PATH, PATH fix; Workspace-account note kept', () => {
    const r = buildOnboardingReport(wslDeps(['/home/s/.local/bin/agy', '/home/s/.local/bin'], '/usr/bin'), policy);
    expect(r.side).toBe('wsl');
    const agy = r.tools.find((t) => t.tool === 'antigravity-cli')!;
    expect(agy).toMatchObject({ installed: true, onPath: false, status: 'fixable' });
    expect(agy.fix).toContain('/home/s/.local/bin');
    expect(agy.notes?.join(' ')).toContain('Workspace');
    expect(r.env.find((e) => e.id === 'path')!.status).toBe('fixable');
    // Windows-only apps are not rows on the WSL side
    expect(r.tools.some((t) => t.tool === 'claude-desktop')).toBe(false);
  });

  test('WSL PATH on a win32 host recognizes both colon-separated directories', () => {
    const deps = wslDeps(['/a/bin', '/usr/bin'], '/a/bin:/usr/bin');
    const report = buildOnboardingReport({ ...deps, hostPath: win32 }, { ...policy, pathDirs: ['/a/bin', '/usr/bin'] });
    expect(report.env.find((e) => e.id === 'path')?.status).toBe('ok');
  });

  test('Codex resolves trailing CODEX_HOME separators using the target platform', () => {
    const windows = winDeps([], { onPath: { codex: 'C:\\bin\\codex.exe' } });
    const wsl = wslDeps([], '/usr/bin', { codex: '/bin/codex' });
    for (const [base, home, auth] of [
      [windows, 'D:/custom/', 'D:\\custom\\auth.json'],
      [windows, 'D:\\custom\\', 'D:\\custom\\auth.json'],
      [wsl, '/workspace/codex/', '/workspace/codex/auth.json'],
    ] as const) {
      const report = buildOnboardingReport({
        ...base, env: { ...base.env, CODEX_HOME: home }, exists: (p) => p === auth,
      }, policy);
      expect(report.tools.find((t) => t.tool === 'codex-cli')?.signedIn).toBe(true);
    }
  });

  test('Codex doctor respects CODEX_HOME over the default credential directory', () => {
    const base = wslDeps(['/home/s/.codex/auth.json'], '/usr/bin', { codex: '/bin/codex' });
    const custom = { ...base, env: { ...base.env, CODEX_HOME: '/workspace/codex' } };
    const row = (deps: OnboardingDeps) => buildOnboardingReport(deps, policy).tools.find((t) => t.tool === 'codex-cli')!;
    expect(row(custom).signedIn).toBe(false);
    expect(row({ ...custom, exists: (p) => p === '/workspace/codex/auth.json' }).signedIn).toBe(true);
    expect(row(base).signedIn).toBe(true);
    const probes: string[] = [];
    const onWindows = row({ ...custom, hostPath: win32, exists: (p) => {
      probes.push(p);
      return p === '/workspace/codex/auth.json';
    } });
    expect(probes).toContain('/workspace/codex/auth.json');
    expect(onWindows.signedIn).toBe(true);
  });

  test('Windows Codex override uses Windows path separators and ignores the default', () => {
    const base = winDeps(['C:\\Users\\s\\.codex\\auth.json'], { onPath: { codex: 'C:\\bin\\codex.exe' } });
    const custom = { ...base, env: { ...base.env, CODEX_HOME: 'D:\\custom' } };
    const row = (deps: OnboardingDeps) => buildOnboardingReport(deps, policy).tools.find((t) => t.tool === 'codex-cli')!;
    expect(row(custom).signedIn).toBe(false);
    expect(row({ ...custom, exists: (p) => p === 'D:\\custom\\auth.json' }).signedIn).toBe(true);
  });

  test('WSL: codex signed in and on PATH → ok row', () => {
    const r = buildOnboardingReport(wslDeps(['/home/s/.codex/auth.json'], '/home/s/.local/bin:/usr/bin', { codex: '/home/s/.local/bin/codex' }), policy);
    expect(r.tools.find((t) => t.tool === 'codex-cli')!.status).toBe('ok');
  });

  test('Windows without winget → winget install lines become a download step with the link, never a fix that cannot run', () => {
    const r = buildOnboardingReport(winDeps([], { noWinget: true }), policy);
    expect(r.env.find((e) => e.id === 'winget')!.status).toBe('human');
    const cd = r.tools.find((t) => t.tool === 'claude-desktop')!;
    expect(cd.status).toBe('human');
    expect(cd.fix).toBeUndefined();
    expect(cd.human).toContain('https://claude.ai/download');
    expect(r.tools.find((t) => t.tool === 'codex-desktop')!.human).toContain('apps.microsoft.com');
  });

  test('a .cmd shim (eln.cmd) reports its version through cmd', () => {
    const shim = 'C:\\Users\\s\\AppData\\Local\\elanous\\bin\\elanous.cmd';
    const r = buildOnboardingReport(winDeps([shim]), policy);
    expect(r.tools.find((t) => t.tool === 'elanous-cli')!.version).toBe('0.4.11-dev.0 x');
  });

  test('Windows: off-PATH Claude Code needs guidance only; saved user PATH leaves only sign-in', () => {
    const spec = policy.tools.find(t => t.id === 'claude-code')!;
    const exe = expandPath(spec.paths!.win32![0]!, winDeps([]))!;
    const dir = win32.dirname(exe);
    for (const userPath of ['', dir + '\\']) {
      const report = buildOnboardingReport(winDeps([exe], { userPath }), policy);
      const row = report.tools.find(t => t.tool === spec.id)!;
      expect(row).toMatchObject({ installed: true, onPath: !!userPath, status: 'human' });
      expect(row.fix).toBeUndefined();
      if (userPath) {
        expect(row.signedIn).toBe(false);
        expect(row.human).toBe(spec.signIn);
      } else {
        expect(row.human).toContain(dir);
        expect(row.human).toMatch(/add .*user PATH/i);
        expect(row.human).toContain('open a new terminal');
      }
      const { ran } = applyOnboardingFixes(report, () => ({ code: 0, output: '' }));
      expect(ran.some(step => step.id === spec.id || /--user-path|SetEnvironmentVariable/i.test(step.line))).toBe(false);
    }
  });

  test('Elanous desktop not installed → the download step comes from the update feed pointer, never a made-up link', () => {
    const feed = { pointer: 'https://updates.example/feed/pointer.json', channel: 'stable' };
    const run = (body: string, code = 0) => () => ({ code, stdout: body });
    expect(feedDownloadLine(feed, 'win32', { run: run('{"v":1,"channels":{"dev":{"version":"0.0.0-test"}},"test_only":true,"published_at":"2026-12-06T01:38:53Z"}') }))
      .toBe('no published Windows build yet (the feed pointer is a test pointer · 2026-12-06T01:38:53Z) — ask the session host for the installer');
    expect(feedDownloadLine(feed, 'win32', { run: run('{"channels":{"stable":{"version":"0.4.11","win32":{"url":"https://updates.example/Elanous-setup.exe"}}}}') }))
      .toBe('download and install: https://updates.example/Elanous-setup.exe');
    expect(feedDownloadLine(feed, 'darwin', { run: run('{"channels":{"stable":{"version":"0.4.11","win32":{"url":"https://x/y.exe"}}}}') })).toContain('no darwin build on the «stable» channel');
    expect(feedDownloadLine(feed, 'win32', { run: run('', 22) })).toContain('could not be read');
    expect(feedDownloadLine(feed, 'win32', { run: run('{"channels":{"stable":{"win32":{"url":"http://insecure/y.exe"}}}}') })).toContain('no win32 build');
    const row = buildOnboardingReport(winDeps([]), policy).tools.find((t) => t.tool === 'elanous-desktop')!;
    expect(row.status).toBe('human');
    expect(row.human).toMatch(/update feed|ask the session host/);
  });

  test('expandPath never guesses an unknown variable', () => {
    expect(expandPath('%NOPE%\\x', { home: '/h', env: {} })).toBeNull();
    expect(expandPath('~/.local/bin', { home: '/h', env: {} })).toBe('/h/.local/bin');
  });

  test('parseWslList reads UTF-16 output with the default marker', () => {
    const raw = '  NAME      STATE    VERSION\r\n* Ubuntu    Stopped  2\r\n  other     Running  2\r\n'.split('').join('\u0000');
    expect(parseWslList(raw).map((d) => d.name)).toEqual(['Ubuntu', 'other']);
  });

  test('Windows native ↔ WSL: the same tool at two versions → versionSkew, a note and an align line for the older side', () => {
    const codex = 'C:\\Users\\s\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe';
    const native = winDeps([codex, 'C:\\Users\\s\\.codex\\auth.json'], { onPath: { codex }, wsl: { code: 0, stdout: '  NAME STATE VERSION\r\n* Ubuntu Running 2\r\n' } });
    const run = native.run;
    native.run = (cmd, args) => (cmd === 'wsl.exe' && args[0] === '-e' ? (args[3]!.includes('codex') ? { code: 0, stdout: 'codex-cli 0.156.1\n' } : { code: 1, stdout: '' }) : run(cmd, args));
    const row = buildOnboardingReport(native, policy).tools.find((t) => t.tool === 'codex-cli')!;
    expect(row.versionSkew).toMatchObject({ otherSide: 'wsl', otherVersion: '0.156.1', older: 'wsl' });
    expect(row.status).toBe('fixable');
    expect(row.fix).toStartWith('wsl.exe -e bash -lc "curl -fsSL https://chatgpt.com/codex/install.sh');
    expect(row.notes?.at(-1)).toBe('version differs: native 0.175.0 · wsl 0.156.1 — the wsl side is older');

    const wsl = wslDeps(['/home/s/.local/bin/codex'], '/home/s/.local/bin:/usr/bin', { codex: '/home/s/.local/bin/codex' });
    const wrun = wsl.run;
    wsl.run = (cmd, args) => (cmd === 'cmd.exe' ? (args[2]!.startsWith('codex') ? { code: 0, stdout: 'codex-cli 0.175.0\r\n' } : { code: 1, stdout: '' }) : cmd.endsWith('codex') ? { code: 0, stdout: 'codex-cli 0.156.1\n' } : wrun(cmd, args));
    const wrow = buildOnboardingReport(wsl, policy).tools.find((t) => t.tool === 'codex-cli')!;
    expect(wrow.versionSkew).toMatchObject({ otherSide: 'native', older: 'wsl' });
    expect(wrow.status).toBe('human'); // not signed in — the sign-in step stays, the skew is a note + align line
    expect(wrow.versionSkew?.align).toContain('chatgpt.com/codex/install.sh');
  });

  test('same version on both sides → no skew', () => {
    const wsl = wslDeps(['/home/s/.local/bin/codex'], '/home/s/.local/bin:/usr/bin', { codex: '/home/s/.local/bin/codex' });
    const wrun = wsl.run;
    wsl.run = (cmd, args) => (cmd === 'cmd.exe' ? { code: 0, stdout: 'codex-cli 0.1.0\r\n' } : wrun(cmd, args));
    expect(buildOnboardingReport(wsl, policy).tools.find((t) => t.tool === 'codex-cli')!.versionSkew).toBeUndefined();
  });

  test('--fix runs each fix line once and never a person step', () => {
    const r = buildOnboardingReport(winDeps([]), policy);
    const lines: string[] = [];
    const { ran, approval } = applyOnboardingFixes(r, (line) => { lines.push(line); return { code: 0, output: '' }; });
    expect(new Set(lines).size).toBe(lines.length);
    // ONBOARD-ELEVATE-ONCE: turning WSL on needs an administrator — never run by the user-level runner; without an admin runner it waits
    expect(ran.some((x) => x.id === 'wsl')).toBe(false);
    expect(approval).toBeUndefined();
    expect(lines.some(line => /wsl/i.test(line))).toBe(false);
    const requested = buildOnboardingReport({ ...winDeps([]), wsl: true }, policy);
    const waiting = applyOnboardingFixes(requested, () => ({ code: 0, output: '' }));
    expect(waiting.approval).toBe('unavailable');
    expect(waiting.ran.some(x => x.id === 'wsl')).toBe(false);
    expect(lines.some((l) => /sign in/i.test(l))).toBe(false);
    const admin: string[][] = [];
    const elevated = applyOnboardingFixes(requested, () => ({ code: 0, output: '' }), { runAdmin: (l) => { admin.push(l); return { approved: true, codes: l.map(() => 0), restartNeeded: false }; } });
    expect(admin).toEqual([['wsl --install --no-distribution']]);
    expect(elevated.ran.find((x) => x.id === 'wsl')?.admin).toBe(true);
  });

  test('eln doctor --onboarding --json prints env and tool rows through the CLI', async () => {
    const outLines: string[] = [];
    const program = new Command().exitOverride();
    registerDoctorCommand(program, { out: { log: async (v: string) => { outLines.push(v); } }, err: { error: () => {} }, setExitCode: () => {}, onboardingDeps: winDeps([]) } as never);
    await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--json']);
    const report = JSON.parse(outLines.join('\n')) as { env: unknown[]; tools: { tool: string }[] };
    expect(report.env.length).toBeGreaterThan(0);
    expect(report.tools.map((t) => t.tool)).toContain('codex-cli');
  });
});

describe('PowerShell 7 row (required · winget → ZIP fallback)', () => {
  test('not installed: winget present → separate ZIP fallback · winget missing → ZIP only · counted as a to-do', () => {
    const pol = loadOnboardingPolicy();
    const withWinget = buildOnboardingReport(winDeps([]), pol);
    const row = withWinget.tools.find((t) => t.tool === 'powershell-7')!;
    expect(row.optional).toBeUndefined();
    expect(row.fix).toContain('--scope user');
    expect(row.fix).toContain('winget install --id Microsoft.PowerShell --source winget');
    expect(row.fix).not.toContain(' || ');
    expect(row.fallback).toContain('Expand-Archive');
    const noWinget = buildOnboardingReport(winDeps([], { noWinget: true }), pol).tools.find((t) => t.tool === 'powershell-7')!;
    expect(noWinget.fix!.startsWith('powershell -NoProfile')).toBe(true);
    expect(noWinget.fix).toContain("'Programs\\PowerShell\\7'");
    const before = buildOnboardingReport(winDeps([]), pol);
    const without = { ...pol, tools: pol.tools.filter((t) => t.id !== 'powershell-7') };
    expect(before.todo).toBe(buildOnboardingReport(winDeps([]), without).todo + 1);
  });
});

describe('PowerShell 7 row is additive once doctor has a pwsh-runtime row (WIN-DOCTOR-SYSTEM-PWSH7-ADDITIVE)', () => {
  const runtime = (status: 'ok' | 'missing' | 'needs-os-baseline') => ({ status, version: '7.6.11', arch: 'x64' as const, dir: 'C:\\r' });
  for (const status of ['ok', 'missing', 'needs-os-baseline'] as const) {
    test(`pwsh-runtime ${status} → no install line · optional · not a to-do · --add keeps the line`, () => {
      const pol = loadOnboardingPolicy();
      const deps = { ...winDeps([]), pwshRuntime: () => runtime(status) };
      const report = buildOnboardingReport(deps, pol);
      const row = report.tools.find((t) => t.tool === 'powershell-7')!;
      expect(row).toMatchObject({ status: 'info', optional: true });
      expect(row.fix).toBeUndefined();
      expect(row.fallback).toBeUndefined();
      expect(row.human).toContain('elanous doctor --add powershell-7');
      const without = { ...pol, tools: pol.tools.filter((t) => t.id !== 'powershell-7') };
      expect(report.todo).toBe(buildOnboardingReport(deps, without).todo);
      const chosen = buildOnboardingReport({ ...deps, add: ['powershell-7'] }, pol).tools.find((t) => t.tool === 'powershell-7')!;
      expect(chosen.fix).toContain('winget install --id Microsoft.PowerShell');
      expect(chosen.fallback).toContain('Expand-Archive');
    });
  }
});

test('Windows keeps build tools out of every tier, even when node-pty is broken', () => {
  const excluded = /\brust\b|build[- ]toolchain|build[- ]?tools/i;
  expect(JSON.stringify(windowsDoctorPolicy())).not.toMatch(excluded);
  for (const present of [false, true]) {
    const { items } = checkReadiness({ platform: 'win32', nodePty: 'broken',
      buildToolchain: { make: present, cxx20: present } });
    expect(JSON.stringify(items)).not.toMatch(excluded);
    expect(items.find(row => row.id === 'node-pty')).toMatchObject({
      tier: 'required', status: 'fixable', remedy: expect.stringContaining('install.ps1'),
    });
  }
});

test('Windows first run folds three optional tools and keeps install links in JSON', () => {
  const report = buildOnboardingReport(winDeps([]), policy);
  const lines = formatOnboardingReport(report);
  expect(lines.join('\n')).not.toContain('manual');
  expect(lines.filter(line => /(?:선택 도구|Optional tools) \(3\)/.test(line))).toHaveLength(1);
  expect(lines.join('\n')).not.toContain('Anthropic.Claude');
  const rows = report.tools.filter(row => row.guide);
  expect(rows.map(row => row.tool).sort()).toEqual(['claude-desktop', 'docker', 'gh-auth']);
  for (const row of rows) {
    expect(row.tier).toBe('optional');
    expect(row.guide).toMatch(/^https:\/\//);
  }
  const { ran } = applyOnboardingFixes(report, () => ({ code: 0, output: '' }));
  expect(ran.some(row => row.id === 'claude-desktop')).toBe(false);
  expect(report.tools.find(row => row.tool === 'elanous-cli')?.tier).toBe('required');
});

test('missing winget only downgrades rg, leaving broken node and Python visible', () => {
  const report = buildOnboardingReport(winDeps([], { noWinget: true }));
  expect(report.tools.find(row => row.tool === 'rg')).toMatchObject({ tier: 'optional', status: 'info' });
  expect(formatOnboardingReport(report).join('\n')).toMatch(/(?:선택 도구|Optional tools) \(4\)/);
  const plan = planDoctorFixes({
    home: '/fixture', env: { LOCALAPPDATA: '/fixture' }, winNode: { run: () => null, exists: () => false }, keyNames: ['EXAMPLE_KEY'], exists: () => false,
    readiness: { platform: 'win32', rgOnPath: false, nodeOnPath: false, codexOnPath: true,
      pythonEnv: { status: 'fixable', evidence: 'broken venv' } },
  });
  expect(plan.items).toContainEqual(expect.objectContaining({ id: 'win-node', status: 'fixable' }));
  expect(plan.items).toContainEqual(expect.objectContaining({ id: 'python-managed', status: 'fixable' }));
  expect(plan.items.some(row => row.id === 'python-env')).toBe(false);
  expect(plan.items.some(row => row.id === 'rg')).toBe(false);
});

test('Windows external Node skips planning and installation only when usable on PATH', () => {
  // where.exe answers from PATH; a hit is only trusted when its folder is an absolute PATH entry (cwd hijack guard).
  const env = { LOCALAPPDATA: 'D:\\Local', NVM_SYMLINK: 'D:\\nvm', PATH: 'D:\\Local\\Programs\\nodejs;D:\\nvm;C:\\Windows' };
  const system = 'D:\\Local\\Programs\\nodejs\\node.exe';
  const nvm = 'D:\\nvm\\node.exe';
  function check(exe: string, onPath: boolean, version: string | null) {
    const winNode: WinNodeInstallDeps = {
      platform: 'win32', arch: 'x64', env, exists: path => path === exe,
      run: (cmd, args) => {
        if (cmd === 'where' && onPath) return { code: 0, stdout: exe };
        if (cmd === exe && args[0] === '-v' && version) return { code: 0, stdout: version };
        return null;
      },
      mkdtemp: prefix => prefix + 'fixture', removeTree: () => {},
      fetchText: () => ({ ok: false, error: 'offline' }),
    };
    expect(detectWinNativeNode(winNode)).toMatchObject({ installed: true, onPath, version });
    const plan = planDoctorFixes({
      home: '/fixture', env, winNode, keyNames: ['EXAMPLE_KEY'], exists: () => false,
      readiness: { platform: 'win32', nodeOnPath: onPath, codexOnPath: true },
    });
    const result = installWinNativeNode(winNode);
    return [plan.items.find(item => item.id === 'win-node')?.status, result.reason ?? result.status];
  }
  expect([check(system, false, 'v26.0.0'), check(nvm, true, null), check(system, true, 'v26.0.0')]).toEqual([
    ['fixable', 'shasums-failed'],
    ['fixable', 'shasums-failed'],
    [undefined, 'already-present'],
  ]);
});

// Keep unrelated managed-Python repairs offline while exercising the whole fix plan.
function readyPython(home: string): Pick<DoctorFixDeps, 'exists' | 'runWindowsPython'> {
  return {
    exists: path => path.endsWith('python.exe') || existsSync(path),
    runWindowsPython: (_, args, env) => ({ code: 0, stdout: args[0] === '--version'
      ? 'Python ' + declaredPythonVersion() : managedPythonRoot(env, home) }),
  };
}

test('rg verification never starts legacy PowerShell when 7 is unavailable', () => {
  const calls: string[] = [];
  expect(windowsRgInstalled({ LOCALAPPDATA: 'C:\\Local' }, () => true, cmd => {
    calls.push(cmd);
    return null;
  })).toBe(false);
  expect(calls.some(cmd => cmd.endsWith('pwsh.exe'))).toBe(true);
  expect(calls.every(cmd => cmd.endsWith('pwsh.exe'))).toBe(true);
});

test('Windows permission warnings never inspect rg or winget', () => {
  const probes: string[] = [];
  doctorPermissionWarnings({
    home: '/fixture', env: {}, keyNames: ['EXAMPLE_KEY'],
    readiness: { platform: 'win32', pathEntries: ['/bin'], rgOnPath: false },
    exists: path => { if (/(rg|winget)\.exe$/i.test(path)) probes.push(path); return false; },
  });
  expect(probes).toEqual([]);
});

test('winget needs consent and a nonzero exit remains a failed repair', () => {
  const home = mkdtempSync(join(tmpdir(), 'winget-fail-'));
  try {
    const calls: string[][] = [];
    const deps: DoctorFixDeps = {
      ...readyPython(home), home, env: { HOME: home, LOCALAPPDATA: home }, keyNames: ['EXAMPLE_KEY'],
      exists: path => path.endsWith('winget.exe') || path.endsWith('python.exe'),
      readiness: { platform: 'win32', pathEntries: ['/bin'], rgOnPath: false, codexOnPath: true },
      runCommand: (command, args) => { calls.push([command, ...args]); return { status: 1, stderr: 'install failed' }; },
    };
    applyDoctorFixes(deps, false);
    expect(calls).toHaveLength(0);
    const result = applyDoctorFixes(deps, true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(1, 5)).toEqual(['install', 'BurntSushi.ripgrep.MSVC', '--scope', 'user']);
    expect(result.exitCode).toBe(1);
    expect(result.items.find(item => item.id === 'rg')?.result).toBe('failed');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

for (const platform of ['darwin', 'linux'] as const) {
  test(platform + ' retains the previous tool rows and no Windows group', () => {
    const deps: OnboardingDeps = { platform, env: { PATH: '/bin' }, home: '/fixture', exists: () => false, run: () => null };
    const report = buildOnboardingReport(deps);
    expect(report.tools.some(row => row.tier || row.guide)).toBe(false);
    expect(formatOnboardingReport(report).join('\n')).not.toMatch(/선택 도구|Optional tools/);
    expect(planDoctorFixes({ home: deps.home, exists: deps.exists, keyNames: ['EXAMPLE_KEY'],
      readiness: { platform, ghOnPath: false } }).manual.map(row => row.id)).toContain('gh-auth');
  });
}

for (const destination of ['Links', 'LinksWithoutPath', 'LinksUnreadable', 'Packages', 'unseen']) {
  test('winget success with unchanged PATH — ' + destination, () => {
    const home = mkdtempSync(join(tmpdir(), 'rg-doctor-'));
    try {
      const root = join(home, 'Microsoft', 'WinGet');
      const exe = destination === 'Packages'
        ? join(root, 'Packages', 'BurntSushi.ripgrep.MSVC_Microsoft.Winget.Source_8wekyb3d8bbwe', 'ripgrep-14-x64', 'rg.exe')
        : join(root, 'Links', 'rg.exe');
      writeFileSync(join(home, 'winget.exe'), '');
      const saved = destination === 'Links' ? String.raw`C:\bin;%LOCALAPPDATA%\Microsoft\WinGet\Links\;` : String.raw`C:\bin`;
      const probe: OnboardingDeps['run'] = (cmd, args) => {
        if (!cmd.endsWith('pwsh.exe')) return null;
        if (args.at(-1)?.includes('$PSVersionTable')) return { code: 0, stdout: '7.5.2' };
        if (args.at(-1) !== "[Environment]::GetEnvironmentVariable('Path','User')") return null;
        return { code: destination === 'LinksUnreadable' ? 1 : 0, stdout: saved + '\r\n' };
      };
      if (destination === 'Packages') {
        mkdirSync(dirname(exe), { recursive: true });
        writeFileSync(exe, '');
      }
      let calls = 0;
      const deps: DoctorFixDeps = {
        ...readyPython(home), home, env: { HOME: home, LOCALAPPDATA: home, PATH: home, ProgramFiles: 'C:\\Program Files' }, keyNames: ['EXAMPLE_KEY'],
        readiness: { platform: 'win32', pathEntries: [home], rgOnPath: false },
        runCommand: (cmd, args) => {
          calls++;
          if (destination === 'Packages') {
            expect(cmd).toBe(join(home, 'winget.exe'));
            expect(args).toContain('--force');
          }
          if (destination !== 'unseen') {
            mkdirSync(dirname(exe), { recursive: true });
            writeFileSync(exe, '', { mode: 0o755 });
          }
          return { status: 0, stderr: '' };
        },
      };
      const apply = () => windowsDoctorProbe.run(probe, () => applyDoctorFixes(deps, true));
      const result = apply();
      const rg = result.items.find(item => item.id === 'rg');
      if (['Packages', 'LinksWithoutPath', 'LinksUnreadable'].includes(destination)) {
        expect(calls).toBe(1);
        expect(rg?.result).toBe('failed');
        expect(rg?.reason).toMatch(/PATH.*(재설치|reinstall)/i);
        return;
      }
      expect(result.exitCode, JSON.stringify(result)).toBe(0);
      if (destination === 'unseen') {
        expect(rg?.result).toBe('skipped');
        expect(rg?.reason).toMatch(/새 셸에서 다시 확인|new shell/i);
      } else {
        expect(rg?.result).toBe('fixed');
        expect(existsSync(exe)).toBe(true);
        expect(apply().items.some(item => item.id === 'rg')).toBe(false);
        expect(calls).toBe(1);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
}

test.each(['missing', 'broken', 'locked'] as const)('Windows node-pty repair — %s', state => {
  const home = mkdtempSync(join(tmpdir(), 'pty-doctor-'));
  try {
    const calls: string[][] = [];
    const addon = join(home, 'node_modules', 'node-pty');
    const fresh = join(addon, 'prebuilds', 'win32-x64', 'conpty.node');
    if (state !== 'missing') mkdirSync(addon, { recursive: true });
    const result = applyDoctorFixes({
      ...readyPython(home), home, env: { HOME: home, PATH: home }, keyNames: ['EXAMPLE_KEY'], realpath: () => home,
      readiness: { platform: 'win32', installPrefix: home, nodePty: state === 'missing' ? 'missing' : 'broken',
        buildToolchain: { make: false, cxx20: false }, pathEntries: [join(home, 'bin')] },
      readFile: () => JSON.stringify({ elanousOptionalIntegrations: { 'node-pty': '^1.1.0' } }),
      shimDir: () => { throw new Error('unexpected build shim'); },
      removeTree: state === 'locked' ? () => { throw new Error('EBUSY'); } : undefined,
      runCommand: (cmd, args, { cwd }) => {
        calls.push([cmd, ...args]);
        if (!existsSync(addon) && cwd === home) {
          mkdirSync(dirname(fresh), { recursive: true });
          writeFileSync(fresh, '');
        }
        return { status: 0, stderr: '' };
      },
      verifyNodePty: dir => dir === join(home, 'node_modules', 'elanous') && existsSync(fresh),
    }, true);
    const repair = result.items.find(item => item.id === 'node-pty-rebuild');
    if (state === 'locked') {
      expect(repair?.result).toBe('failed');
      expect(repair?.reason).toContain('elanous doctor --fix --yes');
      expect(calls).toEqual([]);
      expect(result.exitCode).toBe(1);
      return;
    }
    expect(calls).toEqual([['bun', 'add', '--ignore-scripts', '--no-save', 'node-pty@^1.1.0']]);
    expect(repair?.result).toBe('fixed');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('Windows doctor --fix --yes replaces broken node-pty through the CLI', async () => {
  // main resolves the version directory with realpath (macOS /var → /private/var): compare against the real temp path.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'pty-cli-')));
  try {
    const current = join(home, 'current');
    const addon = join(current, 'node_modules', 'node-pty');
    const marker = join(addon, 'broken');
    const fresh = join(addon, 'prebuilds', 'win32-x64', 'conpty.node');
    mkdirSync(addon, { recursive: true });
    writeFileSync(marker, 'broken');
    const program = new Command().exitOverride();
    const lines: string[] = [];
    registerDoctorCommand(program, {
      ...readyPython(home),
      platform: 'win32', home, repositoryRoot: home, cacheDir: home, configPath: join(home, 'config.yaml'),
      env: { HOME: home, PATH: home, USERPROFILE: home }, userConfig: {} as DoctorCliDeps['userConfig'],
      readiness: { platform: 'win32', installPrefix: home, pathEntries: [join(home, 'bin')], rgOnPath: true },
      readFile: path => path.endsWith('package.json') ? '{"elanousOptionalIntegrations":{"node-pty":"^1.1.0"}}'
        : path.endsWith('external-commands.yaml') ? 'commands: [{name: node-pty, tier: capability, probe: native-module}]' : 'EXAMPLE_KEY=',
      localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
      probeSubscriptionBrains: async () => [],
      probeNodeLts: async () => ({ installed: 'v24.0.0', latestLts: null, minimumMajor: 22, outdated: false, install: null }),
      loadNativeModule: () => existsSync(fresh),
      runCommand: (cmd, args, { cwd }) => {
        expect([cmd, ...args]).toEqual(['bun', 'add', '--ignore-scripts', '--no-save', 'node-pty@^1.1.0']);
        expect(cwd).toBe(current);
        expect(existsSync(addon)).toBe(false);
        mkdirSync(dirname(fresh), { recursive: true });
        writeFileSync(join(addon, 'package.json'), '{"name":"node-pty"}');
        writeFileSync(fresh, 'fixture');
        return { status: 0, stderr: '' };
      },
      verifyNodePty: dir => dir === join(current, 'node_modules', 'elanous') && existsSync(fresh),
      out: { log: line => { lines.push(line); } }, err: { error: message => { throw new Error(message); } },
      setExitCode: code => expect(code).toBe(0),
    });
    await program.parseAsync(['doctor', '--fix', '--yes'], { from: 'user' });
    expect(lines.join('\n')).toContain('node-pty-rebuild: fixed');
    expect(lines.join('\n')).not.toMatch(/: manual\b/);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('--events starts with powershell-7 before environment and tool fixes', () => {
  const report = buildOnboardingReport(winDeps([]), policy);
  report.env.unshift({ id: 'fixture', status: 'fixable', value: '', fix: 'echo fixture' });
  const steps: string[] = [];
  applyOnboardingFixes(report, () => ({ code: 0, output: '' }), {
    onEvent(e) { if (e.t === 'step' && e.status === 'running') steps.push(e.id); },
  });
  expect(steps.slice(0, 2)).toEqual(['powershell-7', 'fixture']);
});

test('WIN-DOCTOR-FIX-ROW-ISOLATION: a line that throws fails alone and the next line still runs', () => {
  const report = buildOnboardingReport(winDeps([]), policy);
  report.env.unshift({ id: 'python', status: 'fixable', value: '', fix: 'locked line' }, { id: 'next', status: 'fixable', value: '', fix: 'next line' });
  const events: unknown[] = [];
  const { ran } = applyOnboardingFixes(report, (line) => {
    if (line === 'locked line') throw Object.assign(new Error("EPERM: operation not permitted, rm 'C:\\stage'"), { code: 'EPERM' });
    return { code: 0, output: '', ...(line === 'next line' ? { warning: 'left a folder' } : {}) };
  }, { onEvent: e => events.push(e) });
  expect(ran.find(r => r.id === 'python')).toMatchObject({ code: 1, error: "EPERM: operation not permitted, rm 'C:\\stage'" });
  expect(ran.find(r => r.id === 'next')).toMatchObject({ code: 0, warning: 'left a folder' });
  expect(events).toContainEqual({ t: 'step', id: 'python', status: 'failed', reason: "EPERM: operation not permitted, rm 'C:\\stage'" });
  expect(events).toContainEqual({ t: 'step', id: 'next', status: 'done', warning: 'left a folder' });
});

test('doctor --onboarding --fix --yes --events emits the PowerShell step first', async () => {
  const lines: string[] = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    out: { log: async (line: string) => { lines.push(line); } }, err: { error: () => {} }, setExitCode: () => {},
    onboardingDeps: winDeps([]), onboardingAdminRunner: null, onboardingFixRunner: liveOnboardingFixRunner('win32', { NODE_ENV: 'test', SystemRoot: String.raw`D:\Win` },
      () => ({ status: 1 })),
  } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--onboarding', '--fix', '--yes', '--events']);
  expect(JSON.parse(lines[0]!)).toMatchObject({ t: 'step', id: 'powershell-7', status: 'running' });
  expect(JSON.parse(lines[1]!)).toMatchObject({ id: 'powershell-7', status: 'failed', shellPath: String.raw`D:\Win\System32\WindowsPowerShell\v1.0\powershell.exe` });
});

for (const valid of [true, false]) {
  test(`winget exits zero but fails verification, ZIP verification succeeds = ${valid}`, () => {
    const report = buildOnboardingReport(winDeps([]), policy);
    report.env = [{ id: 'next', status: 'fixable', value: '', fix: 'powershell -Command Get-Date' }];
    report.tools = report.tools.filter(t => t.tool === 'powershell-7');
    const calls: string[] = [];
    const legacy = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;
    const modern = String.raw`C:\Local\Programs\PowerShell\7\pwsh.exe`;
    const runner = liveOnboardingFixRunner('win32', { NODE_ENV: 'test', LOCALAPPDATA: 'C:\\Local', PSModulePath: 'poison' }, (file, args, opts) => {
      if (file === modern) {
        calls.push('verify');
        return { status: 0, stdout: valid && calls.includes('zip') ? '7.5.2' : '6.0.0' };
      }
      if (file !== 'cmd') return { status: null };
      const line = args[3]!;
      if (line.startsWith('"winget ')) calls.push('winget');
      else if (line.includes('Expand-Archive')) {
        expect(line).toStartWith(`""${legacy}"`);
        expect(opts.env?.PSModulePath).toBeUndefined();
        calls.push('zip');
      } else {
        expect(line).toBe(`""${valid ? modern : legacy}" -Command Get-Date"`);
        expect(opts.env?.PSModulePath).toBe(valid ? 'poison' : undefined);
        calls.push('next');
      }
      return { status: 0 };
    });
    const result = applyOnboardingFixes(report, runner);
    expect(calls).toEqual(['winget', 'verify', 'zip', 'verify', 'next']);
    expect(result.ran.map(r => r.code)).toEqual([valid ? 0 : 1, 0]);
  });
}

test('native-ready reports missing Windows tools only while a saved marker exists', () => {
  const files: string[] = [];
  const deps = winDeps(files);
  expect(buildOnboardingReport(deps).env.some(e => e.id === 'native-ready')).toBe(false);
  files.push('C:\\Users\\s\\AppData\\Local\\Elanous\\native\\mode.before-wsl.json');
  const report = buildOnboardingReport(deps);
  expect(report.env[0]).toMatchObject({ id: 'native-ready', status: 'fixable' });
  expect(report.env[0]!.value).toMatch(/Git.*Node 26.*Python 3\.12\.12.*Codex.*--fix/);
  const ran = applyOnboardingFixes(report, () => ({ code: 0, output: '' })).ran;
  expect(ran.some(r => r.id === 'native-ready')).toBe(false);
  expect(ran.some(r => r.id === 'git')).toBe(true);
});

test('WSL native-ready stays informational on interop failure and never echoes Windows output', () => {
  const deps = wslDeps([], '');
  const base = deps.run;
  const report = buildOnboardingReport(deps);
  expect(report.env[0]).toMatchObject({ id: 'native-ready', status: 'info' });
  expect(report.env[0]!.value).toContain('Windows PowerShell');
  deps.run = (cmd, args) => cmd === 'cmd.exe' && args.includes('--onboarding')
    ? { code: 0, stdout: JSON.stringify({ platform: 'win32', env: [{ id: 'native-ready', status: 'ok', value: 'PRIVATE' }] }) }
    : base(cmd, args);
  const checked = buildOnboardingReport(deps);
  expect(checked.todo).toBe(report.todo);
  expect(checked.env[0]!.value).toContain('--native');
  expect(checked.env[0]!.value).not.toContain('PRIVATE');
});

for (const failure of ['cmd.exe failed', 'invalid JSON']) {
  test(`WSL doctor continues with informational native-ready after ${failure}`, () => {
    const deps = wslDeps([], '');
    const base = deps.run;
    const baseline = buildOnboardingReport(deps);
    let called = false;
    deps.run = (cmd, args) => {
      if (cmd !== 'cmd.exe' || !args.includes('--onboarding')) return base(cmd, args);
      called = true;
      if (failure === 'cmd.exe failed') throw new Error('PRIVATE');
      return { code: 0, stdout: '{PRIVATE' };
    };
    const report = buildOnboardingReport(deps);
    expect(called).toBe(true);
    expect(report.env[0]).toMatchObject({ id: 'native-ready', status: 'info' });
    expect(report.env[0]!.value).toContain('Windows PowerShell');
    expect(JSON.stringify(report)).not.toContain('PRIVATE');
    expect(report.todo).toBe(baseline.todo);
    expect(report.tools).toEqual(baseline.tools);
  });
}

test('doctor verifies the bundled runtime before any onboarding probe', () => {
  const deps = winDeps([]);
  let checked = false;
  const report = buildOnboardingReport({ ...deps, pwshRuntime: () => {
    checked = true;
    return { status: 'signature-invalid', version: pwshRuntimeLock().version, dir: deps.home, arch: 'x64', detail: 'bundled skipped' };
  }, run: (...args) => {
    expect(checked).toBe(true);
    return deps.run(...args);
  } });
  const row = report.env.find(r => r.id === 'pwsh-runtime');
  expect(row?.value).toContain('bundled skipped');
  expect(row?.fix).toBe(PWSH_RUNTIME_FIX_LINE);
});
