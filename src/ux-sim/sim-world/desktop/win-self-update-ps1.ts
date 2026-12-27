import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeInstallArgs } from '../../../../apps/desktop/src/first-run-win-native.js';
import { cliReleasePolicy, needsCliUpgrade, pickCliSource } from '../../../../apps/desktop/src/first-run-cli-release.js';
import { runUpdateForInstallation } from '../../../cli/self-update.js';
import { cliVersionLine } from '../../../version/build-stamp.js';
import { packageVersion } from '../../../version/code-revision.js';
import type { SimWorldScenario } from '../types.js';

const modern = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
const legacy = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const ps1 = readFileSync(new URL('../../../../scripts/install.ps1', import.meta.url), 'utf8');

async function update(os: NodeJS.Platform, mode: 'normal' | 'legacy' | 'offline' | 'integrity' = 'normal') {
  const prefix = mkdtempSync(join(tmpdir(), "eln 한글 'update-"));
  try {
    const cliRoot = join(prefix, 'current', 'node_modules', 'elanous');
    mkdirSync(cliRoot, { recursive: true });
    const marker = join(prefix, 'install.json');
    const pkg = join(cliRoot, 'package.json');
    const source = 'https://example.invalid/releases/download/v0.4.17/elanous.tgz';
    // ps1-encoding: not-ps1 initial install JSON
    writeFileSync(marker, JSON.stringify({ version: '0.4.17', source }));
    // ps1-encoding: not-ps1 initial package JSON
    writeFileSync(pkg, JSON.stringify({ version: '0.4.17' }));
    const urls: string[] = [];
    const calls: string[][] = [];
    const windows = os === 'win32';
    let script = '';
    const result = await runUpdateForInstallation({ version: '0.4.18' }, { cliRoot, release: {
      os, releaseBase: 'https://example.invalid/releases/',
      shell: {
        env: { ProgramFiles: 'C:\\Program Files', SystemRoot: 'C:\\Windows', SHELL: 'C:\\Git\\bash.exe' },
        existsSync: path => path === legacy || (mode !== 'legacy' && path === modern) || path === 'C:\\Git\\bash.exe',
      },
      out: { log() {}, error() {} }, kickDocsIndex() {},
      listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }), isReleaseRunActive: () => false,
      async fetchInstaller(url) {
        urls.push(url);
        if (mode === 'offline') throw new Error('HTTP 503');
        return windows ? ps1 : 'echo installer';
      },
      run(command, args, cwd, input, env) {
        calls.push([command, ...args]);
        assert.equal(cwd, prefix);
        assert.equal(env?.ELANOUS_VERSION, '0.4.18');
        assert.equal(env?.ELANOUS_RELEASE_BASE, 'https://example.invalid/releases');
        assert.equal(env?.ELANOUS_INSTALL_SOURCE, '');
        if (windows) {
          script = args[args.indexOf('-File') + 1]!;
          assert.match(script, /[\\/]install\.ps1$/);
          assert.equal(readFileSync(script, 'utf8'), '\uFEFF' + ps1);
          assert.equal(input, undefined);
        } else assert.equal(input, 'echo installer');
        if (mode === 'integrity') return { status: 1, stderr: 'checksum mismatch' };
        // ps1-encoding: not-ps1 updated install JSON
        writeFileSync(marker, JSON.stringify({ version: '0.4.18', source }));
        // ps1-encoding: not-ps1 updated package JSON
        writeFileSync(pkg, JSON.stringify({ version: '0.4.18' }));
        return { status: 0, stderr: '' };
      },
    } });
    assert.deepEqual(urls, [windows ? 'https://example.invalid/releases/download/v0.4.18/install.ps1'
      : 'https://example.invalid/releases/download/v0.4.18/install.sh']);
    if (mode === 'offline') assert.deepEqual(calls, []);
    else if (windows) {
      assert.deepEqual(calls, [[mode === 'legacy' ? legacy : modern, '-NoLogo', '-NoProfile', '-NonInteractive',
        '-ExecutionPolicy', 'Bypass', '-File', script, '-Yes', '-Prefix', prefix, '-NoModifyPath']]);
      assert.equal(existsSync(script), false);
    } else assert.deepEqual(calls, [['bash', '-s', '--', '--yes', '--no-modify-path', '--allow-downgrade', '--prefix', prefix]]);
    const failed = mode === 'offline' || mode === 'integrity';
    assert.equal(result.exitCode, failed ? 1 : 0, result.reason);
    assert.equal(result.installedVersion, failed ? null : '0.4.18');
    const version = JSON.parse(readFileSync(marker, 'utf8')).version;
    assert.equal(version, failed ? '0.4.17' : '0.4.18');
    const line = cliVersionLine({ version: packageVersion(cliRoot), sha: '', source: 'installed', codeRoot: cliRoot });
    assert.equal(line.split(' ')[0], version);
    return { os, url: urls[0], shell: calls[0]?.[0], version, line, reason: result.reason, rc: result.exitCode };
  } finally { rmSync(prefix, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-SELF-UPDATE-PS1',
    title: 'Windows release update runs PowerShell 7 once and reaches the desktop release',
    async run(ctx) {
      assert.match(ps1, /param\([^)]*\[switch\] \$Yes\b/);
      assert.equal(needsCliUpgrade('0.4.17', '0.4.18'), true);
      const bundled = await pickCliSource(cliReleasePolicy(), {
        appVersion: '0.4.18',
        bundled: () => ({ version: '0.4.18', installer: 'install.sh', tarball: 'C:\\App Files\\elanous.tgz' }),
      }, async () => { throw new Error('unexpected feed request'); });
      assert.equal(bundled.kind, 'bundled');
      assert.deepEqual(nativeInstallArgs('install.ps1', bundled.tarball), [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-NonInteractive', '-File', 'install.ps1', '-Source', 'C:\\App Files\\elanous.tgz',
      ]);
      const result = await update('win32');
      assert.equal(result.version, bundled.version);
      assert.equal(needsCliUpgrade(result.version, '0.4.18'), false);
      ctx.recorder.event('update.windows', result);
      return { ok: true };
    },
  },
  {
    id: 'WIN-SELF-UPDATE-PS1-EDGES',
    title: 'PowerShell 5.1 fallback, failed download and integrity check, unchanged POSIX stdin',
    async run(ctx) {
      const fallback = await update('win32', 'legacy');
      const offline = await update('win32', 'offline');
      assert.equal(offline.reason, '설치기 다운로드 실패 (https://example.invalid/releases/download/v0.4.18/install.ps1): Error: HTTP 503');
      const integrity = await update('win32', 'integrity');
      assert.equal(integrity.reason, '설치 실패: checksum mismatch');
      ctx.recorder.event('update.edges', { fallback, offline, integrity, mac: await update('darwin'), linux: await update('linux') });
      return { ok: true };
    },
  },
];
