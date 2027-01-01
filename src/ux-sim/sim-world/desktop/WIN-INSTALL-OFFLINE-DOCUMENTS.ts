// WIN-INSTALL-OFFLINE-DOCUMENTS — 12-22 real Windows 11 (arm64 VM · 0.4.24-dev): Documents pointed at a shared folder that was
// offline, install.ps1 stopped at the PowerShell profile step and rolled the whole first-run install back («kit» step, exit 1).
// Synthetic event: the profile's parent folder cannot be created (a plain file stands where the folder should be).
// C1 the installer opens the profile only through Open-InstallerProfile, which answers $null instead of throwing · C2 on a host with
// PowerShell the real function is run: unreachable → no profile + a WARN line, reachable → the profile is created. 🔗 내부 문서 `DESKTOP-APP`
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import type { SimWorldScenario } from '../types.js';

const source = readFileSync(new URL('../../../../scripts/install.ps1', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const block = (name: string) => {
  const start = source.indexOf(`function ${name}`);
  return start < 0 ? '' : source.slice(start, source.indexOf('\n}\n', start) + 2);
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-INSTALL-OFFLINE-DOCUMENTS',
  title: 'An offline Documents folder skips the PowerShell profile and never stops the Windows install',
  async run(ctx) {
    const open = block('Open-InstallerProfile');
    const body = source.slice(source.indexOf('\n$profilePath = $null'));
    const gated = body.includes('if ($profilePath) { $profilePath = Open-InstallerProfile $profilePath }');
    const bare = /New-Item[^\n]*\$profile(Directory|Path)/.test(body);
    ctx.recorder.event('win.install.profile-door', { gated, bare, answersNull: /catch \{[\s\S]*return \$null/.test(open) });
    if (!gated || bare || !/catch \{[\s\S]*return \$null/.test(open)) return { ok: false, diff: 'install.ps1 touches the profile folder outside Open-InstallerProfile' };

    const shell = (process.platform === 'win32' ? ['pwsh.exe', 'powershell.exe'] : ['pwsh'])
      .find(name => spawnSync(name, ['-NoProfile', '-Command', 'exit 0']).status === 0);
    ctx.recorder.event('win.install.profile-exec', { shell: shell ?? 'not run: no PowerShell on this host' });
    if (!shell) return { ok: true };
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'offline-documents-'));
    try {
      // ps1-encoding: not-ps1 offline-folder collision fixture
      writeFileSync(join(work, 'offline'), 'not a folder');
      const script = join(work, 'probe.ps1');
      writePs1File(script, `param([string] $Path)\n$ErrorActionPreference = 'Stop'\n${block('Read-Text')}\n${open}\n$r = Open-InstallerProfile $Path\n[Console]::Out.WriteLine("RESULT=" + $(if ($null -eq $r) { 'none' } else { 'opened' }))\n`);
      const run = (path: string) => spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', path], { encoding: 'utf8' });
      const offline = run(join(work, 'offline', 'WindowsPowerShell', 'profile.ps1'));
      const reachable = join(work, 'Documents', 'WindowsPowerShell', 'profile.ps1');
      const online = run(reachable);
      if (offline.status !== 0 || !offline.stdout.includes('RESULT=none') || !offline.stdout.includes('WARN:')) return { ok: false, diff: `offline: ${offline.status} ${offline.stdout}${offline.stderr}` };
      return online.stdout.includes('RESULT=opened') && existsSync(reachable) ? { ok: true } : { ok: false, diff: `reachable: ${online.stdout}${online.stderr}` };
    } finally { rmSync(work, { recursive: true, force: true }); }
  },
}];
