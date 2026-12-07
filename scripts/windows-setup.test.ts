import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
  expect(kit).toContain('curl -fsSL https://deb.nodesource.com/setup_lts.x | bash -');
  expect(kit).toContain('apt-get -o DPkg::Lock::Timeout=600 install -y -q git curl ca-certificates build-essential python3 python3-venv unzip xz-utils ripgrep');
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
  expect(kit).toContain("printf '%s' \"$e\" | grep -q 'openai-codex'");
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
