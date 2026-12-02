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
  expect(kit).toContain('-NoExit -EncodedCommand $encoded');
  expect(kit).toContain('New-ScheduledTaskTrigger -AtLogOn -User $user');
  expect(kit).toContain(`'${url}'`);
  // Unregistering the running task kills its window (12-02 bare VM): the task run only disables it.
  expect(kit).toContain("Disable-ScheduledTask -TaskName $taskName");
  expect(kit).toContain("$apps = if ($env:ELANOUS_KIT_INSTALL_APPS -eq '1')");
});

test('the check prints the three tool lines and the line for IT', () => {
  for (const row of ['$rows.Elanous =', '$rows.Codex =', '$rows.Claude =']) expect(kit).toContain(row);
  expect(kit).toContain("Write-Host 'Send this line to your IT team:'");
});

test('the desktop onboarding page and the customer guide hand out the same line', () => {
  const line = `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${url} | iex"`;
  const page = readFileSync(join(import.meta.dir, '../apps/desktop/src/wsl-onboarding.html'), 'utf8');
  const guide = readFileSync(join(import.meta.dir, '../docs/conductor/WINDOWS-LAB-SETUP-GUIDE.md'), 'utf8');
  expect(page).toContain(line.replaceAll('"', '&quot;'));
  expect(guide).toContain(line);
});
