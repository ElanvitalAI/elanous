// WIN-ONBOARD-USER-PATH-EXPAND-SZ — every user-PATH writer goes through one door per transport:
//   TS  = ensureWinUserPathDir (src/platform/win-node-install.ts) · used by doctor --add rust, Node, the onboarding PATH fix line
//   PS  = the Get/Set-ElanousUserPathValue functions in scripts/install.ps1 (the downloaded installer cannot import TS)
// ① WIN-USER-PATH-ONE-DOOR scans src · apps · scripts: a direct user-PATH write anywhere else turns it red.
// ② WIN-ONBOARD-USER-PATH-EXPAND-SZ runs the onboarding fix line through the real fix runner and the real CLI entry.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { applyOnboardingFixes, liveOnboardingFixRunner, type OnboardingDeps, type OnboardingReport } from '../../../cli/doctor-onboarding.js';
import { winUserPathFixLine } from '../../../platform/win-node-install.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = join(import.meta.dir, '../../../..');

/** Doors: the only files allowed to write HKCU\Environment Path, and how many write sites each may hold. */
const DOORS: Readonly<Record<string, number>> = { 'src/platform/win-node-install.ts': 1, 'scripts/install.ps1': 1 };
// Door write sites (Registry key methods) — allowed only in DOORS.
const DOOR_WRITE = /\.(?:SetValue|DeleteValue)\(\s*['"]Path['"]/i;
export const WRITERS: readonly RegExp[] = [
  // .NET setter, any quoting / target spelling ('User' · "User" · [EnvironmentVariableTarget]::User · [System.Environment]).
  /SetEnvironmentVariable\(\s*['"]Path['"][^\n]*(?:['"]User['"]|EnvironmentVariableTarget\]::User)/i,
  /\bsetx(?:\.exe)?\s+(?:\/m\s+)?["']?path\b/i,
  /\breg(?:\.exe)?\s+add\s+["']?(?:HKCU|HKEY_CURRENT_USER)\\+Environment/i,
  // PowerShell registry provider: New-/Set-/Remove-ItemProperty on HKCU:\Environment, Registry::HKEY_CURRENT_USER\Environment, or -Name Path.
  /\b(?:New|Set|Remove)-ItemProperty\b[^\n]*(?:\\Environment\b|-Name\s+['"]?Path\b)/i,
  // Static Registry API: [Microsoft.Win32.Registry]::SetValue('HKEY_CURRENT_USER\Environment', 'Path', …).
  /Registry\]::SetValue\([^\n]*Environment/i,
  DOOR_WRITE,
];
const TEXT = /\.(?:[cm]?[jt]sx?|ps1|psm1|cmd|bat|nsh|nsi|cs|rs|py|sh)$/i;
// Tests and sim fixtures model the old writers on purpose; comments may name them.
const SKIP = /(?:\.test\.[cm]?[jt]sx?$|\.sim\.test\.|^src\/ux-sim\/|\.d\.ts$|\.test\.ps1$)/;
const COMMENT = /^\s*(?:\/\/|\/?\*|#|<#|REM\b|::)/i;

export function scanUserPathWriters(files: readonly string[], read: (file: string) => string): string[] {
  const violations: string[] = [];
  const counts: Record<string, number> = {};
  for (const file of files) {
    if (!TEXT.test(file) || SKIP.test(file)) continue;
    let text: string;
    try { text = read(file); } catch { continue; }
    text.split(/\r?\n/).forEach((line, i) => {
      if (COMMENT.test(line) || !WRITERS.some(re => re.test(line))) return;
      if (file in DOORS && DOOR_WRITE.test(line) && !WRITERS.slice(0, -1).some(re => re.test(line))) {
        if (/\.SetValue\(/i.test(line)) counts[file] = (counts[file] ?? 0) + 1;
        return;
      }
      violations.push(`${file}:${i + 1}: ${line.trim().slice(0, 140)}`);
    });
  }
  for (const [file, max] of Object.entries(DOORS)) {
    if (!files.includes(file)) continue;
    if ((counts[file] ?? 0) !== max) violations.push(`${file}: expected ${max} user-PATH write site(s) in the door, found ${counts[file] ?? 0}`);
  }
  return violations;
}

function trackedFiles(): string[] {
  const r = spawnSync('git', ['ls-files', '-z', 'src', 'apps', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, 'git ls-files failed');
  return r.stdout.split('\0').filter(Boolean);
}

/** HKCU\Environment as Windows keeps it, driven by the scripts the shared door actually sends. */
export function fakeHkcu(init: { keyExists?: boolean; raw?: string | null; kind?: 'ExpandString' | 'String' }, env: Record<string, string>) {
  const reg = { keyExists: init.keyExists ?? true, raw: init.raw ?? null, kind: init.kind ?? 'ExpandString', writes: 0, broadcasts: 0, refuseWrite: false };
  const result = (status: number, stdout = '') => ({ status, stdout, stderr: '' });
  const handle = (script: string, vars?: Readonly<Record<string, string | undefined>>) => {
    if (script.includes("GetValue('Path', $null, 'DoNotExpandEnvironmentNames')")) {
      if (!reg.keyExists) return script.includes('if ($null -eq $key) { exit 0 }') ? result(0) : result(1);
      return result(0, reg.raw === null ? '' : script.includes("GetValueKind('Path')") ? reg.kind + '\n' + reg.raw : reg.raw);
    }
    if (script.includes("SetValue('Path', $env:ELANOUS_WIN_NODE_USER_PATH")) {
      if (reg.refuseWrite) return result(1);
      if (script.includes("CreateSubKey('Environment')")) reg.keyExists = true;
      else if (!reg.keyExists) return result(1);
      reg.raw = vars?.ELANOUS_WIN_NODE_USER_PATH ?? '';
      reg.kind = vars?.ELANOUS_WIN_NODE_USER_PATH_KIND === 'String' ? 'String' : 'ExpandString';
      reg.writes++;
      return result(0);
    }
    if (script.includes('SendMessageTimeout') && script.includes('"Environment"')) { reg.broadcasts++; return result(0); }
    return null;
  };
  const execute = (_file: string, args: string[], opts: { env?: NodeJS.ProcessEnv }) =>
    handle(args.at(-1) ?? '', opts.env) ?? result(1);
  const probe: OnboardingDeps = {
    platform: 'win32', home: env.USERPROFILE!, env, exists: () => false,
    run: (_cmd, args, vars) => {
      const r = handle(args.at(-1) ?? '', vars);
      return r && { code: r.status, stdout: r.stdout, stderr: r.stderr };
    },
  };
  return { reg, execute, probe };
}

const env = { USERPROFILE: 'C:\\Users\\s', LOCALAPPDATA: 'C:\\Users\\s\\AppData\\Local', SystemRoot: 'C:\\Windows' };
const dir = 'C:\\Users\\s\\.local\\bin';
const line = winUserPathFixLine(dir);

function fixOnce(host: ReturnType<typeof fakeHkcu>, fix = line, asPathLine = true) {
  const report = { side: 'native', platform: 'win32', env: [], todo: 1,
    tools: [{ tool: 'claude-code', label: 'Claude Code', side: 'native', installed: true, onPath: false, path: dir + '\\claude.exe',
      version: null, signedIn: null, status: 'fixable', fix }] } as unknown as OnboardingReport;
  // A malformed PATH line is not the door's line: it falls through to cmd (the fake runs nothing → failure), never a write.
  const { ran } = applyOnboardingFixes(report, liveOnboardingFixRunner('win32', { ...process.env, ...env }, asPathLine ? host.execute : () => ({ status: 1, stdout: '', stderr: '' })));
  assert.deepEqual(ran.map(r => r.line), [fix]);
  return ran[0]!.code;
}

async function cli(host: ReturnType<typeof fakeHkcu>, args: string[], probe: OnboardingDeps = host.probe) {
  const lines: string[] = [];
  const errors: string[] = [];
  let exit = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { onboardingDeps: probe, out: { log: l => lines.push(l) }, err: { error: l => errors.push(l) }, setExitCode: c => { exit = c; } });
  await program.parseAsync(['doctor', ...args], { from: 'user' });
  return { exit, lines, errors };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-USER-PATH-ONE-DOOR',
  title: 'No code in src · apps · scripts writes the Windows user PATH outside the shared door',
  async run(ctx) {
    const files = trackedFiles();
    const violations = scanUserPathWriters(files, file => readFileSync(join(ROOT, file), 'utf8'));
    assert.deepEqual(violations, []);
    // The scanner itself: each writer variant, planted alone, is exactly one violation; a comment is none.
    const planted: Record<string, string> = {
      'src/a.ts': "run(`[Environment]::SetEnvironmentVariable('Path', $p, 'User')`)",
      'src/b.ts': 'ps(\'[System.Environment]::SetEnvironmentVariable("PATH", $p, [System.EnvironmentVariableTarget]::User)\')',
      'scripts/c.cmd': 'setx PATH "%PATH%;C:\\x"',
      'scripts/d.cmd': 'reg add "HKCU\\Environment" /v Path /t REG_EXPAND_SZ /d x /f',
      'scripts/e.ps1': "$k.SetValue('Path', $v, 'ExpandString')",
      'scripts/f.ps1': "[Microsoft.Win32.Registry]::SetValue('HKEY_CURRENT_USER\\Environment', 'Path', $v, 'ExpandString')",
      'scripts/g.ps1': "New-ItemProperty -Path 'HKCU:\\Environment' -Name Path -Value $v -PropertyType ExpandString -Force",
      'scripts/h.ps1': "Set-ItemProperty -Path 'HKCU:\\Environment' -Name 'Path' -Value $v",
      'scripts/i.ps1': "Set-ItemProperty -LiteralPath Registry::HKEY_CURRENT_USER\\Environment -Name Path -Value $v",
      'scripts/j.ps1': 'Set-ItemProperty $envKey -Name Path -Value $v',
      'src/k.ts': "// never [Environment]::SetEnvironmentVariable('Path', x, 'User')",
    };
    const caught = Object.keys(planted).map(file => [file, scanUserPathWriters([file], f => planted[f]!).length] as const);
    assert.deepEqual(caught, Object.keys(planted).map(file => [file, file === 'src/k.ts' ? 0 : 1]));
    ctx.recorder.event('user-path.one-door', { files: files.length, violations: violations.length, planted: caught.filter(([, n]) => n).length });
    return { ok: true };
  },
}, {
  id: 'WIN-ONBOARD-USER-PATH-EXPAND-SZ',
  title: 'The onboarding PATH fix line keeps %VAR% text and the value kind, adds once, and fails honestly',
  async run(ctx) {
    // ① REG_EXPAND_SZ with %USERPROFILE% / %LOCALAPPDATA% → prepended once, raw text and kind kept, broadcast.
    const raw = '%USERPROFILE%\\bin;%LOCALAPPDATA%\\Programs\\tool;C:\\old';
    const expand = fakeHkcu({ raw }, env);
    assert.equal(fixOnce(expand), 0);
    assert.deepEqual([expand.reg.raw, expand.reg.kind, expand.reg.writes, expand.reg.broadcasts], [dir + ';' + raw, 'ExpandString', 1, 1]);
    // re-run: already there → zero writes.
    assert.equal(fixOnce(expand), 0);
    assert.deepEqual([expand.reg.writes, expand.reg.broadcasts], [1, 1]);

    // ② present as %USERPROFILE%\.Local\Bin\ (REG_EXPAND_SZ · other case · trailing \) → zero writes.
    const present = fakeHkcu({ raw: 'C:\\old;%USERPROFILE%\\.Local\\Bin\\' }, env);
    assert.equal(fixOnce(present), 0);
    assert.equal(present.reg.writes, 0);

    // ③ REG_SZ: the same text is literal (Windows never expands it) → added once, kind stays REG_SZ.
    const sz = fakeHkcu({ raw: '%USERPROFILE%\\.local\\bin;C:\\old', kind: 'String' }, env);
    assert.equal(fixOnce(sz), 0);
    assert.deepEqual([sz.reg.raw, sz.reg.kind, sz.reg.writes], [dir + ';%USERPROFILE%\\.local\\bin;C:\\old', 'String', 1]);

    // ④ no HKCU\Environment key → key and REG_EXPAND_SZ Path created.
    const keyless = fakeHkcu({ keyExists: false }, env);
    assert.equal(fixOnce(keyless), 0);
    assert.deepEqual([keyless.reg.keyExists, keyless.reg.raw, keyless.reg.kind], [true, dir, 'ExpandString']);

    // ⑤ write refused → the step fails (code 1) and the value is untouched.
    const locked = fakeHkcu({ raw: 'C:\\old' }, env);
    locked.reg.refuseWrite = true;
    assert.equal(fixOnce(locked), 1);
    assert.deepEqual([locked.reg.raw, locked.reg.writes], ['C:\\old', 0]);

    // ⑥ the same line typed by hand: `elanous doctor --user-path "<dir>"` → the same door.
    const hand = fakeHkcu({ raw }, env);
    const typed = await cli(hand, ['--user-path', dir, '--json']);
    assert.equal(typed.exit, 0);
    assert.equal(JSON.parse(typed.lines.at(-1)!).updated, true);
    assert.deepEqual([hand.reg.raw, hand.reg.kind], [dir + ';' + raw, 'ExpandString']);
    // must② — one absolute directory only: `;` would smuggle a second entry, quotes/control chars are refused; UNC is valid.
    // r1b: Windows-forbidden characters after the drive/UNC root (`C:\good:bad` · `C:\a|b` · `\\srv\sh\a?b`) are refused too.
    for (const bad of ['C:\\good;C:\\other', 'C:\\a"b', 'C:\\a\nb', ' C:\\x', 'C:\\good:bad', 'C:\\a|b<c>', '\\\\srv\\sh\\a?b*']) {
      const refused = await cli(hand, ['--user-path', bad]);
      assert.equal(refused.exit, 1, bad);
    }
    assert.equal(hand.reg.writes, 1);
    assert.equal(fixOnce(hand, winUserPathFixLine('C:\\good;C:\\other'), false), 1);
    assert.equal(hand.reg.writes, 1);
    const unc = '\\\\fileserver\\tools\\bin';
    assert.equal((await cli(hand, ['--user-path', unc])).exit, 0);
    assert.equal(hand.reg.raw, unc + ';' + dir + ';' + raw);
    const relative = await cli(hand, ['--user-path', '.local\\bin']);
    assert.equal(relative.exit, 1);
    const posix = await cli(hand, ['--user-path', dir], { ...hand.probe, platform: 'darwin' });
    assert.equal(posix.exit, 1);
    assert.equal(hand.reg.writes, 2);
    ctx.recorder.event('onboard.user-path', { expand: expand.reg.writes, present: present.reg.writes, szKind: sz.reg.kind, keyless: keyless.reg.keyExists, refused: locked.reg.writes });
    return { ok: true };
  },
}];
