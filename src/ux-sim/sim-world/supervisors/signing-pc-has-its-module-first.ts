import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { buildRemoteSignCommand } from '../../../../scripts/release-loop/desktop-win-sign-node.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIGNING-PC-HAS-ITS-MODULE-FIRST',
  title: 'Signing preparation installs its module before building',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'signing-module');
    mkdirSync(root, { recursive: true });
    const fake = `#!/bin/sh
printf '%s\\n' "$0 $*" >> "$SCENE_LOG"
case "$*" in
  *'Get-Command pwsh.exe'*) exit 0 ;;
  *'Install-Module'*)
    n=0; [ ! -f "$SCENE_COUNT" ] || n=$(cat "$SCENE_COUNT"); n=$((n+1)); echo "$n" > "$SCENE_COUNT"
    case "$SCENE_MODE:$n" in fail:*|retry:1) echo 'gallery installer exploded' >&2; exit 1;; esac
    exit 0 ;;
  *'Get-Command Invoke-TrustedSigning'*) [ "$SCENE_MODE" = missing ] && { echo 'Invoke-TrustedSigning is not discoverable' >&2; exit 1; }; [ "$SCENE_MODE" = newer ] && echo 9.9.9 || echo "$SCENE_VERSION"; exit 0 ;;
esac
exit 1
`;
    for (const name of ['powershell.exe', 'pwsh.exe']) {
      // ps1-encoding: not-ps1 fixture .exe command shims
      const path = join(root, name); writeFileSync(path, fake); chmodSync(path, 0o755);
    }
    const opts = { remoteWorkDir: 'C:\\work', version: '0.4.28', logonChildRelPath: 'apps/desktop/build/win-sign-logon-child.ps1', tempPasswordLength: 32, buildTimeoutMs: 60000, maxOutputBytes: 100000, pipeDrainTimeoutMs: 1000, disposableHost: true };
    for (const dpapi of [true, false]) {
      const script = buildRemoteSignCommand({ ...opts, dpapi });
      const prep = script.indexOf('bun build/prepare-trusted-signing.cjs');
      if (prep < 0 || script.indexOf('bun run dist:win:signed', prep) < prep) return { ok: false, diff: `build route ${dpapi} lacks preparation before build` };
    }
    const { approvedVersion, pinBuilder } = createRequire(import.meta.url)('../../../../apps/desktop/build/prepare-trusted-signing.cjs') as {
      approvedVersion(): string; pinBuilder(version: string, file: string): void };
    const version = approvedVersion();
    // electron-builder 26 as installed: it would bring the newest version beside ours.
    const manager = join(root, 'windowsSignAzureManager.js');
    // ps1-encoding: not-ps1 fixture windowsSignAzureManager.js
    writeFileSync(manager, 'exec("Install-Module -Name TrustedSigning -MinimumVersion 0.5.0 -Force -Repository PSGallery");');
    for (let again = 0; again < 2; again++) pinBuilder(version, manager);
    if (readFileSync(manager, 'utf8') !== `exec("Install-Module -Name TrustedSigning -RequiredVersion ${version} -Force -Repository PSGallery");`) return { ok: false, diff: 'electron-builder may still bring another version' };
    // ps1-encoding: not-ps1 fixture windowsSignAzureManager.js
    writeFileSync(manager, 'exec("Install-PSResource TrustedSigning");');
    try { pinBuilder(version, manager); return { ok: false, diff: 'an unknown way to install the module was accepted' }; } catch { /* stops, as it should */ }
    for (const [mode, attempts, ok] of [['retry', 2, true], ['fail', 3, false], ['missing', 3, false], ['newer', 1, false]] as const) {
      const log = join(root, `${mode}.log`), count = join(root, `${mode}.count`);
      rmSync(log, { force: true }); rmSync(count, { force: true });
      const child = spawnSync(process.execPath, ['-e', `const { basename } = require('node:path').win32; const { spawnSync } = require('node:child_process'); try { require('./apps/desktop/build/prepare-trusted-signing.cjs').prepareTrustedSigning(undefined, (f, a, o) => spawnSync(basename(f), a, o)) } catch (error) { console.error(error.message); process.exitCode = 1 }`], {
        cwd: process.cwd(), encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, SCENE_LOG: log, SCENE_COUNT: count, SCENE_MODE: mode, SCENE_VERSION: version },
      });
      const lines = readFileSync(log, 'utf8').trim().split('\n');
      const installations = lines.filter(line => line.includes('Install-Module'));
      ctx.recorder.event('signing.module', { mode, status: child.status, attempts: installations.length });
      if ((child.status === 0) !== ok || installations.length !== attempts) return { ok: false, diff: `${mode}: status ${child.status}, attempts ${installations.length}` };
      if (!installations.every(line => line.includes('pwsh.exe') && line.includes(`-RequiredVersion ${version} `) && line.includes('-Scope CurrentUser'))) return { ok: false, diff: 'installation did not use the signing shell and fixed version' };
      if (mode === 'fail' && !child.stderr.includes('gallery installer exploded')) return { ok: false, diff: 'installer error text lost' };
      if (mode === 'newer' && !child.stderr.includes('loads TrustedSigning 9.9.9')) return { ok: false, diff: 'another version would sign' };
      if (mode === 'missing' && !child.stderr.includes('Invoke-TrustedSigning is not discoverable')) return { ok: false, diff: 'missing command counted as success' };
      if (mode === 'retry' && !lines.at(-1)?.includes('Get-Command Invoke-TrustedSigning')) return { ok: false, diff: 'build released without command discovery' };
    }
    return { ok: true };
  },
}];
