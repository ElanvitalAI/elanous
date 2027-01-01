import { execFileSync } from 'node:child_process';
import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { KIT_RUNS, wslConf } from '../src/ux-sim/sim-world/desktop/win-wsl-keeps-own-ubuntu.js';

// The Windows lab setup kit runs through `irm <url> | iex` on customer PCs (12-02 · DESKTOP-WIN-WSL-WIZARD).
// Measured on a bare Windows 11 Hyper-V guest; these checks keep the properties that run depended on.
const kit = readFileSync(join(import.meta.dir, 'windows-setup.ps1'), 'utf8');
const url = 'https://raw.githubusercontent.com/ElanvitalAI/elanous/main/scripts/windows-setup.ps1';

test('the kit is ASCII only (Windows PowerShell 5.1 reads a BOM-less script in the ANSI code page)', () => {
  const offending = [...kit].map((character, index) => ({ character, index })).filter(({ character }) => character.charCodeAt(0) > 0x7e || (character.charCodeAt(0) < 0x20 && !'\r\n\t'.includes(character)));
  expect(offending).toEqual([]);
});

test('no top-level exit: under `irm | iex` an exit would close the person\'s own PowerShell window', () => {
  expect(kit).not.toMatch(/^\s*exit\b/m);
  expect(kit.trimEnd().split('\n').at(-1)).toBe("Invoke-ElanousWindowsSetup $(if ($args -contains 'check') { 'check' } elseif ($args -contains 'apps') { 'apps' } else { '' })");
});

test('only Microsoft-signed Windows tools act on Windows; Linux packages are installed as root inside WSL', () => {
  // `wsl --install` keeps the console stdin; with an empty stdin it never installed the WSL package (12-02 restart loop).
  expect(kit).toContain("Run 'wsl.exe' @('--install', '--no-distribution') 1800 -Console");
  expect(kit).toContain("if ($count -ge 2) {");
  expect(kit).toContain("Run 'wsl.exe' @('--install', '-d', $distro, '--no-launch') 3600");
  expect(kit).toContain('curl -fsSL https://deb.nodesource.com/setup_${node_major}.x | bash -');
  expect(kit).toContain('apt-get -o DPkg::Lock::Timeout=600 install -y -q git curl ca-certificates build-essential python3 python3-venv unzip xz-utils ripgrep pkg-config');
  expect(kit).toContain("$made = Bash 'root'");
  // An existing Linux user (Ubuntu first-run, IT pre-setup) keeps its password; only a user the kit creates gets none.
  expect(kit).toMatch(/if ! id -u "\$u" >\/dev\/null 2>&1; then\n[^\n]*\n  useradd --create-home --shell \/bin\/bash "\$u"\n  passwd -d "\$u"/);
});

test('the resume after the restart re-downloads the kit at sign-in, with no script file on disk', () => {
  expect(kit).toContain("irm '$kitUrl' | iex");
  expect(kit).toContain('-NonInteractive -WindowStyle Hidden -EncodedCommand $encoded');
  expect(kit).not.toContain('-NoExit');
  expect(kit).toContain('New-ScheduledTaskTrigger -AtLogOn -User $user');
  expect(kit).toContain(`'${url}'`);
  // Unregistering the running task kills its window (12-02 bare VM): the task run only disables it.
  expect(kit).toContain("Disable-ScheduledTask -TaskName $taskName");
  expect(kit).toContain("$apps = if ($env:ELANOUS_KIT_INSTALL_APPS -eq '1')");
});

test('the check prints the three tool lines and the line for IT', () => {
  for (const row of ['$rows.Elanous =', '$rows.Tools =', '$rows.SignIn =']) expect(kit).toContain(row);
  expect(kit).toContain("Write-Host 'Send this line to your IT team:'");
});

test('the desktop onboarding page and the customer guide hand out the same line', () => {
  const line = `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${url} | iex"`;
  const page = readFileSync(join(import.meta.dir, '../apps/desktop/src/wsl-onboarding.html'), 'utf8');
  const guide = readFileSync(join(import.meta.dir, '../docs/conductor/WINDOWS-LAB-SETUP-GUIDE.md'), 'utf8');
  expect(page).toContain(line.replaceAll('"', '&quot;'));
  expect(guide).toContain(line);
});

test('12-03 clean VM frictions stay fixed: no Ubuntu metrics question, eln on the non-login PATH, progress dots', () => {
  expect(kit).toContain("$consentKey = 'HKCU:\\Software\\Canonical\\Ubuntu'");
  expect(kit).toContain("-Name 'UbuntuInsightsConsent' -Value 0 -PropertyType DWord");
  expect(kit).toContain('sudo -n ln -sf "$HOME/.local/share/elanous/bin/$b" "/usr/local/bin/$b"');
  expect(kit).toContain("while (-not $process.WaitForExit(15000)) {");
  expect(kit).toContain("if ($script:ElanousKitProgress) { Write-Host -NoNewline '.'; $dots = $true }");
});

test('Ubuntu is a work place too: official Codex CLI and agy installers, Windows browser for sign-in links', () => {
  expect(kit).toContain("command -v codex >/dev/null 2>&1 || npm install -g @openai/codex");
  expect(kit).toContain('curl -fsSL https://antigravity.google/cli/install.sh -o "$t"');
  expect(kit).toContain('if ! bash "$t" </dev/null; then');
  expect(kit).not.toContain('install.sh | bash </dev/null');
  expect(kit).toContain('sudo -n ln -sf "$HOME/.local/bin/agy" /usr/local/bin/agy');
  expect(kit).toContain('[ -n "$BROWSER" ] || export BROWSER=/usr/local/bin/elanous-open-url');
  expect(kit).toContain("signed in: $signed (one subscription is enough)");
  expect(kit).toContain("-c 'eln login status --json --refresh'");
  expect(kit).toContain("if ($signed -and $linux.signinstatus -eq 'OK')");
  expect(kit).toContain('Not signed in');
  expect(kit).toContain('Sign-in unknown');
  expect(kit).not.toContain('oauthAccount');
  expect(kit).toContain('echo "agy skipped on $(uname -m) (Windows on ARM)"');
});

test('Windows setup suppresses welcome, never starts a distro shell, and requires consent to restart', () => {
  expect(kit).toContain("-Name 'OOBEComplete' -Value 1 -PropertyType DWord");
  expect(kit.indexOf("-Name 'OOBEComplete'")).toBeLessThan(kit.indexOf("Run 'wsl.exe' @('--install'"));
  expect(kit).toContain("Run 'wsl.exe' @('--install', '-d', $distro, '--no-launch', '--web-download')");
  expect(kit).not.toContain('Microsoft\\WindowsApps');
  expect(kit).toContain("'Elanous Setup', 'YesNo', 'Question', 'Button2', 'DefaultDesktopOnly'");
  expect(kit).toContain("return ($answer -eq 'Yes')");
  expect(kit).toMatch(/-or -not \(Confirm-Restart\)\) \{[^}]*return\s*\}[\s\S]*Run 'shutdown.exe'/);
  expect(kit.match(/Run 'shutdown\.exe'/g)).toHaveLength(1);
});

const powershell = Bun.which('pwsh') ?? Bun.which('powershell.exe');
test.skipIf(!powershell)('actual PowerShell restart path registers resume and schedules shutdown only after consent', () => {
  const result = Bun.spawnSync([
    powershell!, '-NoProfile', '-NonInteractive', '-File', join(import.meta.dir, 'windows-setup-restart.test.ps1'),
    '-KitPath', join(import.meta.dir, 'windows-setup.ps1'),
  ]);
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(0);
}, 20_000);

// DESKTOP-WIN-ENV-AUTOSETUP (대표 12-14 «WSL 설치도 doctor 에서 자동 · 사람 손 1번 · 파워셸 7.X»): the desktop's first run is
// the only door — the kit also prepares PowerShell 7, stops only on outside causes, and hands the desktop a table + codes.
test('PowerShell 7 is measured first, installed with winget Microsoft.PowerShell (MSIX, no UAC), retried once, never fatal', () => {
  expect(kit).toContain("function Find-PowerShell7 {");
  expect(kit).toContain("Join-Path $env:ProgramFiles 'PowerShell\\7\\pwsh.exe'");
  expect(kit).toContain("Get-AppxPackage -Name 'Microsoft.PowerShell'");
  // Windows PowerShell 5.1 hands the package Version over as a string; the MSIX alias reports 0.0.0.0 (both measured 12-14).
  expect(kit).toContain('(Get-VersionOrNull $package.Version).Major -ge 7');
  expect(kit).toContain("& $onPath.Source -NoLogo -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()'");
  // id measured 12-14 on a Windows 11 test PC: `winget show --id Microsoft.PowerShell -e --source winget` → 7.7.1 · msixbundle
  expect(kit).toContain("Install-WithWinget 'Microsoft.PowerShell' @('-s', 'winget')");
  expect(kit).toMatch(/for \(\$attempt = 1; \$attempt -le 2; \$attempt\+\+\) \{/);
  expect(kit).toContain("$script:ElanousKitBlocked += $it.winget");
  expect(kit).toContain("setup goes on without it.");
  // It runs at the top of step 1 — before any WSL preflight can stop the run — and not as SYSTEM (MSIX is per user).
  const order = ["Step '1/7 Windows and WSL'", 'if (-not $isSystem) { Install-PowerShell7 }', 'if ($build -lt 19041)'].map((mark) => kit.indexOf(mark));
  expect(order.every((at) => at >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  // The desktop's approval guide leaves on the kit's first PowerShell 7 line too (the elevated run logs it first).
  const setup = readFileSync(join(import.meta.dir, '../apps/desktop/src/first-run-setup.ts'), 'utf8');
  expect(setup).toContain('/Installing WSL|WSL is ready|== 2\\/7|PowerShell 7/');
});

test('outside causes stop the run with a code: low disk space joins build, virtualization, policy, admin, network, restarts', () => {
  for (const code of ['admin', 'virtualization', 'policy', 'build', 'network', 'restarts', 'disk', 'winget']) expect(kit).toMatch(new RegExp(`\\n    ${code} = '`));
  expect(kit).toContain("if ($env:ELANOUS_KIT_MIN_FREE_GB -match '^\\d+$') { $minFreeGb = [int]$env:ELANOUS_KIT_MIN_FREE_GB }");
  // DriveInfo: a nested Windows PowerShell 5.1 read Get-PSDrive's Free as empty («0 GB» → a false stop · 12-14 test PC); unknown (null/negative) = -1 = no stop; a real 0 bytes free still stops.
  expect(kit).toContain('(New-Object System.IO.DriveInfo -ArgumentList $root).AvailableFreeSpace');
  expect(kit).not.toContain('Get-PSDrive');
  expect(kit).toContain('if ($null -eq $free -or $free -lt 0) { return -1 }');
  // Only when WSL or Ubuntu still has to be installed — a ready PC never stops on disk space.
  expect(kit).toMatch(/if \(-not \$wslReady\) \{\n    if \(\$freeGb -ge 0 -and \$freeGb -lt \$minFreeGb\) \{ \$script:ElanousKitBlocked \+= \$it\.disk;[^\n]*stopping here\."; Invoke-Check; return \}/);
  expect(kit).toMatch(/if \(-not \$found\) \{\n    if \(\$freeGb -ge 0 -and \$freeGb -lt \$minFreeGb\) \{ \$script:ElanousKitBlocked \+= \$it\.disk;[^\n]*stopping here\."; Invoke-Check; return \}/);
  // «stopping here» is already the desktop's fail line (the step fails with the kit's own sentence, not a spinner).
  const policy = readFileSync(join(import.meta.dir, '../graphs/policies/desktop-first-run.yaml'), 'utf8');
  expect(policy).toMatch(/fail_match: "stopping here\|/);
  expect(policy).toContain('{ match: "Installing PowerShell 7", percent: 7, label: "Installing PowerShell 7 (≈1 min)"');
});

test('check.json gives the desktop its final table (WSL, Ubuntu, PowerShell, Elanous) and the blocked codes', () => {
  const check = kit.slice(kit.indexOf('function Invoke-Check {'), kit.indexOf('function Remove-ResumeTask {'));
  const order = ['$rows.WSL =', '$rows.Ubuntu =', '$rows.PowerShell =', '$rows.Elanous =', '$rows.Tools =', '$rows.SignIn ='].map((row) => check.indexOf(row));
  expect(order.every((at) => at > 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(check).toContain("$rows.Ubuntu = if ($linux.user -and $linux.user -ne 'root')");
  expect(check).toContain('$blocked = @($it.Keys | Where-Object { $itLines -contains $it[$_] } | Sort-Object)');
  expect(check).toContain('blocked = $blocked; complete = $true }');
  // the desktop's signal that a whole check.json is coming (policy windows_kit.check_begins_match) — logged before any probe
  expect(check.includes("Log 'check begins'")).toBe(true);
  expect(check.indexOf("Log 'check begins'")).toBeLessThan(check.indexOf('$rows.WSL ='));
  // written whole to a temporary file, then moved into place: the desktop never reads half a check.json
  expect(check).toContain("$checkTmp = Join-Path $stateDir 'check.json.tmp'");
  expect(check).toContain('Set-Content -LiteralPath $checkTmp -Encoding UTF8');
  expect(check).toContain("Move-Item -LiteralPath $checkTmp -Destination (Join-Path $stateDir 'check.json') -Force");
  expect(check.indexOf('Set-Content -LiteralPath $checkTmp')).toBeLessThan(check.indexOf('Move-Item -LiteralPath $checkTmp'));
});

test.skipIf(!powershell)('actual PowerShell: the real kit with only winget, wsl.exe, the package list and PATH mocked — installs, one retry, PATH runtime version, disk stop, check.json', () => {
  const result = Bun.spawnSync([
    powershell!, '-NoProfile', '-NonInteractive', '-File', join(import.meta.dir, 'windows-setup-pwsh.test.ps1'),
    '-KitPath', join(import.meta.dir, 'windows-setup.ps1'),
  ]);
  expect(result.stderr.toString()).toBe('');
  expect(result.stdout.toString().trim().split(/\r?\n/)).toEqual(['ok missing-then-installed', 'ok winget-fails-twice', 'ok already-installed', 'ok path-file-7-runtime-6', 'ok path-file-6-runtime-7', 'ok path-alias-0-runtime-7']);
  expect(result.exitCode).toBe(0);
}, 60_000); // 출처: 12-14 Windows test PC — five kit runs of the PowerShell 7 harness took ~10 s under Windows PowerShell 5.1

test.skipIf(!powershell)('actual PowerShell: an Ubuntu the person already had gets no new user and no installation over it', () => {
  const result = Bun.spawnSync([
    powershell!, '-NoProfile', '-NonInteractive', '-File', join(import.meta.dir, 'windows-setup-ubuntu.test.ps1'),
    '-KitPath', join(import.meta.dir, 'windows-setup.ps1'),
  ]);
  expect(result.stderr.toString()).toBe('');
  expect(result.stdout.toString().trim().split(/\r?\n/)).toEqual(KIT_RUNS.map((name) => `ok ${name}`));
}, 60_000);

test('/etc/wsl.conf keeps the lines of the person, and one copy of it from before the first run', () => {
  const home = mkdtempSync(join(tmpdir(), 'wsl-conf-'));
  try {
    const before = '[network]\nhostname = mine\n[user]\ndefault=kim\n';
    const conf = wslConf(before, home);
    expect(conf.after).toBe(`${before}[boot]\nsystemd=true\n`);
    expect(conf.kept).toBe(before);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('the disk check reads the volume WSL installs to (the profile), and PATH pwsh is always asked its own version', () => {
  expect(kit).toContain('if ($env:LOCALAPPDATA) { $root = [IO.Path]::GetPathRoot($env:LOCALAPPDATA) }');
  const find = kit.slice(kit.indexOf('function Find-PowerShell7 {'), kit.indexOf('function Get-VersionOrNull'));
  expect(find).not.toContain('$onPath.Version');
});

// DESKTOP-WIN-RESUME-OPEN-APP (12-14 Korean rehearsal: after the WSL restart the kit resumed but no Elanous window opened — the
// person had to find the icon, a 4th input; no Run/RunOnce value existed). The app registers its own one-time reopen (HKCU
// RunOnce, as the signed-in person — the elevated kit may run as another administrator) and stages the restart question in its
// language beside the kit; the kit (ASCII) reads it from its own folder first and writes no RunOnce itself.
test('the restart question comes from the app (its language · reopens or «open Elanous»), read from the kit\'s own folder', () => {
  expect(kit).toContain("$question = Read-StateLine 'restart-prompt.txt'");
  expect(kit).toContain('if ($kitFile) { $dirs += (Split-Path -Parent $kitFile) }');
  expect(kit).not.toMatch(/RunOnce'|\\RunOnce/);
  const host = readFileSync(join(import.meta.dir, '../apps/desktop/src/first-run-win.ts'), 'utf8');
  expect(host).toContain("export const RESTART_PROMPT_FILE = 'restart-prompt.txt';");
  expect(host).toContain("export const REOPEN_RUNONCE_VALUE = 'ElanousSetupResume';");
});

test.skipIf(!powershell)('PowerShell SignIn requires both a provider and OK evidence', () => {
  expect(signInRow({ signedin: 'Claude', signinstatus: 'OK', elnstatus: 'known' })).toBe('OK');
  expect(signInRow({ signedin: 'Claude', signinstatus: 'FAIL', elnstatus: 'known' })).toBe('FAIL');
  expect(signInRow({ signedin: '', signinstatus: 'OK', elnstatus: 'unknown' })).toBe('FAIL');
}, 30000);

function signInRow(linux: Record<string, string>) {
  const branch = kit.match(/^    \$signed = if \(\$linux\)[^]*?(?=^    \$base \+=)/m)?.[0];
  if (!branch) throw new Error('missing SignIn branch');
  const script = `$ErrorActionPreference = 'Stop'
$linux = ConvertFrom-Json $env:KIT_PROBE
$rows = @{}
${branch}
$rows.SignIn[0]`;
  return execFileSync(powershell!, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', KIT_PROBE: JSON.stringify(linux) },
  }).trim();
}

test.skipIf(!powershell)('install.ps1 --yes skips confirmation and reaches architecture validation offline', () => {
  const prefix = mkdtempSync(join(tmpdir(), 'installer-confirm-'));
  try {
    for (const yes of [false, true]) {
      const result = Bun.spawnSync([powershell!, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', join(import.meta.dir, 'install.ps1'), ...(yes ? ['--yes'] : []), '-Prefix', prefix, '-NoModifyPath'], {
        env: { ...process.env, NODE_ENV: 'test', ELANOUS_INSTALL_TEST_FAIL_PROMPT: '1',
          ELANOUS_INSTALL_LANG: 'en', PROCESSOR_ARCHITEW6432: 'ARM64', PROCESSOR_ARCHITECTURE: 'ARM64' },
      });
      expect(result.stderr.toString()).toContain(yes ? 'Windows on ARM (ARM64)' : 'unexpected confirmation prompt');
      expect(result.exitCode).toBe(yes ? 78 : 1);
      expect(readdirSync(prefix)).toEqual([]);
    }
  } finally { rmSync(prefix, { recursive: true, force: true }); }
}, 30000);

test('WSL base tools use release policies and never stop the kit on a partial failure', () => {
  const stage = kit.slice(kit.indexOf("Step '4/7 Base tools"), kit.indexOf("Step '5/7 Codex"));
  expect(stage).toMatch(/\n  Invoke-WslBaseTools\s*$/);
  expect(stage).toContain("Bash 'root' ($cache + $common + $baseScript)");
  expect(stage).toContain('Bash $linuxUser ($common + $devScript)');
  expect(stage).toContain('policy .python-version');
  expect(stage).toContain('policy graphs/policies/subscription-sign-in.yaml');
  expect(stage).toContain('policy graphs/policies/dev-toolchains.yaml');
  expect(stage).toContain('uv python install "$pin"');
  expect(stage).toContain('--default-toolchain "$channel" --profile minimal');
  expect(stage).not.toMatch(/3\.12\.12|\b26\b|1\.100\.1|\bstable\b|setup_lts|\bsudo\b|set -e|Invoke-Check; return/);
  expect(stage).toMatch(/prepare_python && py=.*\|\| py=.*\nprepare_node && js=.*\|\| js=.*\nprepare_rust && rs=.*\|\| rs=/);
});
