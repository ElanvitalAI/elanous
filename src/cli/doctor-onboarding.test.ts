// WIN-ONBOARD-DOCTOR-NATIVE-WSL — the onboarding doctor's rows on each side, from injected probes (no real machine).
import { describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { applyOnboardingFixes, buildOnboardingReport, expandPath, feedDownloadLine, formatOnboardingReport, loadOnboardingPolicy, parseWslList, type OnboardingDeps } from './doctor-onboarding.js';
import { registerDoctorCommand } from './doctor-cli.js';

const policy = loadOnboardingPolicy();

function winDeps(files: string[], opts: { wsl?: { code: number; stdout: string } | null; onPath?: Record<string, string>; noWinget?: boolean; userPath?: string } = {}): OnboardingDeps {
  const env = { LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local', APPDATA: 'C:\\Users\\s\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\s', PATH: 'C:\\Windows' };
  return {
    platform: 'win32', env, home: 'C:\\Users\\s', exists: (p) => files.includes(p),
    run: (cmd, args) => {
      if (cmd === 'cmd' && args[1] === 'ver') return { code: 0, stdout: 'Microsoft Windows [Version 10.0.19045.6456]\r\n' };
      if (cmd === 'wsl.exe') return opts.wsl === undefined ? { code: 1, stdout: '' } : opts.wsl;
      if (cmd === 'powershell' && args[2]?.includes("'Path','User'")) return { code: 0, stdout: opts.userPath ?? '' };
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

  test('clean Windows: nothing installed, WSL absent → every tool row is a fix or a person step, WSL row is fixable', () => {
    const r = buildOnboardingReport(winDeps([]), policy);
    expect(r.side).toBe('native');
    const wsl = r.env.find((e) => e.id === 'wsl')!;
    expect(wsl.status).toBe('fixable');
    expect(wsl.fix).toContain('wsl --install');
    for (const t of r.tools) expect(t.installed).toBe(false);
    expect(r.tools.find((t) => t.tool === 'codex-cli')!.fix).toContain('chatgpt.com/codex/install.ps1');
    expect(r.tools.find((t) => t.tool === 'claude-desktop')!.fix).toContain('Anthropic.Claude');
    expect(r.tools.find((t) => t.tool === 'antigravity-app')!.status).toBe('human'); // a person step: «✗ you» (MAC-ONBOARD-FIX-CONVERGE)
    expect(r.todo).toBeGreaterThanOrEqual(r.tools.length);
    expect(formatOnboardingReport(r).at(-1)).toContain('To do');
  });

  test('Windows with WSL on but no distribution → the WSL row installs a distribution (no «WSL missing»)', () => {
    const r = buildOnboardingReport(winDeps([], { wsl: { code: 0, stdout: '\uFEFFN\u0000A\u0000M\u0000E\u0000 STATE VERSION\r\n' } }), policy);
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

  test('Windows: Claude Code installed in ~\\.local\\bin but off PATH → user-PATH fix; already in the saved user PATH → only sign-in left', () => {
    const exe = 'C:\\Users\\s\\.local\\bin\\claude.exe';
    const off = buildOnboardingReport(winDeps([exe]), policy).tools.find((t) => t.tool === 'claude-code')!;
    expect(off).toMatchObject({ installed: true, onPath: false, status: 'fixable' });
    expect(off.fix).toContain("SetEnvironmentVariable('Path', 'C:\\Users\\s\\.local\\bin;'");
    const saved = buildOnboardingReport(winDeps([exe], { userPath: 'C:\\Windows;C:\\Users\\s\\.local\\bin\\' }), policy).tools.find((t) => t.tool === 'claude-code')!;
    expect(saved).toMatchObject({ onPath: true, status: 'human' });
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
    expect(approval).toBe('unavailable');
    expect(lines.some((l) => /sign in/i.test(l))).toBe(false);
    const admin: string[][] = [];
    const elevated = applyOnboardingFixes(r, () => ({ code: 0, output: '' }), { runAdmin: (l) => { admin.push(l); return { approved: true, codes: l.map(() => 0), restartNeeded: false }; } });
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

describe('PowerShell 7 row (optional · winget → ZIP fallback · never a to-do)', () => {
  test('not installed: winget present → winget || ZIP · winget missing → ZIP only · not counted as a to-do', () => {
    const pol = loadOnboardingPolicy();
    const withWinget = buildOnboardingReport(winDeps([]), pol);
    const row = withWinget.tools.find((t) => t.tool === 'powershell-7')!;
    expect(row.optional).toBe(true);
    expect(row.fix).toContain('winget install --id Microsoft.PowerShell --source winget');
    expect(row.fix).toContain(' || powershell');
    const noWinget = buildOnboardingReport(winDeps([], { noWinget: true }), pol).tools.find((t) => t.tool === 'powershell-7')!;
    expect(noWinget.fix!.startsWith('powershell -NoProfile')).toBe(true);
    expect(noWinget.fix).toContain("'Programs\\PowerShell\\7'");
    const before = buildOnboardingReport(winDeps([]), pol);
    const without = { ...pol, tools: pol.tools.filter((t) => t.id !== 'powershell-7') };
    expect(before.todo).toBe(buildOnboardingReport(winDeps([]), without).todo);
  });
});
