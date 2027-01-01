import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanupWindowsOldUpdateFiles } from '../src/instance/cli-bin.js';

const installerSourcePath = resolve(import.meta.dir, 'install.ps1');
const fixtures: string[] = [];

interface FindPowerShellSpawnResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly error?: Error;
}

interface FindPowerShellDeps {
  readonly platform?: NodeJS.Platform;
  readonly spawn?: (command: string, args: readonly string[]) => FindPowerShellSpawnResult;
  readonly realpath?: (path: string) => string;
}

function defaultFindPowerShellSpawn(command: string, args: readonly string[]): FindPowerShellSpawnResult {
  const result = spawnSync(command, [...args], { encoding: 'utf8' });
  return {
    status: result.status,
    stdout: typeof result.stdout === 'string' ? result.stdout : '',
    error: result.error,
  };
}

function findPowerShell(deps: FindPowerShellDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform;
  const run = deps.spawn ?? defaultFindPowerShellSpawn;
  const resolveRealpath = deps.realpath ?? realpathSync;
  if (platform === 'win32') {
    const seen = new Set<string>();
    for (const candidate of ['pwsh.exe', 'powershell.exe']) {
      let located: FindPowerShellSpawnResult;
      try {
        located = run('where.exe', [candidate]);
      } catch {
        continue;
      }
      if (located.error || located.status !== 0) continue;
      const foundPaths = located.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      for (const foundPath of foundPaths) {
        const key = foundPath.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const probe = run(foundPath, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']);
          if (!probe.error && probe.status === 0) return foundPath;
        } catch {
          // Candidate failed to execute; try the next path or candidate.
        }
      }
    }
    return undefined;
  }
  for (const candidate of ['pwsh', 'powershell']) {
    const located = run('which', [candidate]);
    const found = located.status === 0 ? located.stdout.split(/\r?\n/).find((line) => line.trim()) : undefined;
    if (found) return resolveRealpath(found.trim());
  }
  return undefined;
}

const powershell = findPowerShell();

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Ps1LockFixture {
  readonly home: string;
  readonly prefix: string;
  readonly localAppData: string;
  readonly bunVersion: string;
  readonly bunDir: string;
  readonly bunExe: string;
  readonly binDir: string;
  readonly elanousShim: string;
  readonly elnShim: string;
  readonly oldVersionDir: string;
  readonly currentLink: string;
  readonly installJson: string;
  readonly profilePath: string;
  readonly oldProfileContent: string;
  readonly oldShimContent: string;
  readonly oldBunSentinel: string;
  readonly wrapperPath: string;
  readonly bunArchive: string;
  readonly bunChecksums: string;
  readonly newBunBinary: string;
}

function createTarball(home: string, opts: { version: string; includeEntrypoint: boolean }): string {
  const stagingName = `staging-${opts.version}-${opts.includeEntrypoint ? 'ok' : 'no-entry'}`;
  const pkgDir = join(home, stagingName, 'package');
  mkdirSync(join(pkgDir, 'bin'), { recursive: true });
  writeFileSync(
    join(pkgDir, 'package.json'),
    JSON.stringify({ name: 'elanous', version: opts.version, bin: { elanous: 'bin/elanous.mjs' } }),
  );
  if (opts.includeEntrypoint) {
    writeFileSync(join(pkgDir, 'bin', 'elanous.mjs'), `console.log("${opts.version}");\n`);
  }
  const archive = join(home, `elanous-${opts.version}-${opts.includeEntrypoint ? 'ok' : 'no-entry'}.tgz`);
  const tarCmd = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const packed = spawnSync(tarCmd, ['-czf', archive, '-C', join(home, stagingName), 'package'], { encoding: 'utf8' });
  expect(packed.status, packed.stderr).toBe(0);
  return archive;
}

function stripBenignPowerShellWarnings(stderr: string): string {
  return stderr
    .split(/\r?\n/)
    .filter((line) => !/^\s*WARNING:\s/i.test(line))
    .join('\n')
    .trim();
}

function buildInstallerEnv(
  fx: Ps1LockFixture,
  opts: RunInstallerOptions,
  baseEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const pathWithoutBun = platform === 'win32'
    ? `${baseEnv.SystemRoot ?? 'C:\\Windows'}\\System32`
    : '/usr/bin:/bin';
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path') delete env[key];
  }
  env.NODE_ENV = 'test';
  env.HOME = fx.home;
  env.USERPROFILE = fx.home;
  env.LOCALAPPDATA = fx.localAppData;
  env.PATH = pathWithoutBun;
  env.BUN_INSTALL_CACHE_DIR = join(fx.home, 'bun-cache');
  env.ELANOUS_POWERSHELL_PROFILE = fx.profilePath;
  env.ELANOUS_INSTALL_LANG = 'en';
  env.ELANOUS_TEST_BUN_GITHUB_ARCHIVE = fx.bunArchive;
  env.ELANOUS_TEST_BUN_CHECKSUMS = fx.bunChecksums;
  env.ELANOUS_TEST_GITHUB_BUN = fx.newBunBinary;
  if (opts.allowUserPathStep) {
    delete env.ELANOUS_INSTALL_NO_USER_PATH;
  } else {
    env.ELANOUS_INSTALL_NO_USER_PATH = '1';
  }
  if (opts.failStep) {
    env.ELANOUS_TEST_FAIL_STEP = opts.failStep;
  } else {
    delete env.ELANOUS_TEST_FAIL_STEP;
  }
  return env;
}

function createLockFixture(opts: { nonOwnedElnShim?: boolean } = {}): Ps1LockFixture {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'elanous-ps1-lock-')));
  fixtures.push(home);
  const prefix = join(home, 'prefix');
  const localAppData = join(home, 'LocalAppData');
  const bunVerResult = spawnSync(process.execPath, ['--version'], { encoding: 'utf8' });
  expect(bunVerResult.status, bunVerResult.stderr).toBe(0);
  const bunVersion = bunVerResult.stdout.trim();
  const bunDir = join(localAppData, 'Elanous', 'runtime', 'bun', bunVersion);
  const binDir = join(prefix, 'bin');
  const oldVersionDir = join(prefix, 'versions', '0.4.17');
  const oldEntryDir = join(oldVersionDir, 'node_modules', 'elanous', 'bin');
  mkdirSync(bunDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(oldEntryDir, { recursive: true });

  const oldBunSentinel = 'OLD-BUN-BINARY-0.4.17';
  const bunExe = join(bunDir, 'bun.exe');
  writeFileSync(bunExe, oldBunSentinel);

  writeFileSync(join(oldVersionDir, 'node_modules', 'elanous', 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.17' }));
  writeFileSync(join(oldEntryDir, 'elanous.mjs'), 'console.log("0.4.17");\n');
  const currentLink = join(prefix, 'current');
  symlinkSync(oldVersionDir, currentLink, process.platform === 'win32' ? 'junction' : 'dir');

  const elanousShim = join(binDir, 'elanous.cmd');
  const elnShim = join(binDir, 'eln.cmd');
  writeFileSync(
    elanousShim,
    `@echo off\r\nrem elanous-wrapper\r\n"${process.execPath}" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n`,
  );
  const oldShimContent = readFileSync(elanousShim, 'utf8');
  writeFileSync(elnShim, opts.nonOwnedElnShim ? '@echo off\r\necho custom-user-eln\r\n' : oldShimContent);

  const installJson = join(prefix, 'install.json');
  writeFileSync(installJson, JSON.stringify({ version: '0.4.17', versionDir: 'versions/0.4.17' }));

  const profileDir = join(home, 'Documents', 'WindowsPowerShell');
  mkdirSync(profileDir, { recursive: true });
  const profilePath = join(profileDir, 'Microsoft.PowerShell_profile.ps1');
  const oldProfileContent = '# existing-user-profile\r\n';
  writeFileSync(profilePath, oldProfileContent, 'utf8');

  // Standalone copy of scripts/install.ps1 pinned to the real running bun version (no git/checkout coupling).
  const standaloneDir = join(home, 'standalone');
  mkdirSync(standaloneDir, { recursive: true });
  const standaloneInstaller = join(standaloneDir, 'install.ps1');
  const rawScript = readFileSync(installerSourcePath, 'utf8');
  writeFileSync(standaloneInstaller, rawScript.replace('__ELANOUS_BUN_VERSION__', bunVersion), 'utf8');

  // Local bun bootstrap archive & checksums (zero network).
  const bunArchive = join(home, 'bun-windows-x64.zip');
  writeFileSync(bunArchive, 'mock-bun-archive');
  const bunChecksums = join(home, 'SHASUMS256.txt');
  const archiveSha = createHash('sha256').update(readFileSync(bunArchive)).digest('hex');
  writeFileSync(bunChecksums, `${archiveSha}  bun-windows-x64.zip\n`);

  let newBunBinary = process.execPath;
  if (process.platform !== 'win32') {
    newBunBinary = join(home, 'fake-bun');
    writeFileSync(newBunBinary, `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' '${bunVersion}'; exit 0; fi
if [ "$1" = "add" ]; then
  for arg in "$@"; do case "$arg" in *.tgz) archive="$arg" ;; esac; done
  mkdir -p node_modules/elanous
  tar -xzf "$archive" -C node_modules/elanous --strip-components=1
  exit $?
fi
exit 0
`);
    chmodSync(newBunBinary, 0o755);
  }

  const wrapperPath = join(home, 'invoke-install-lock.ps1');
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
  writeFileSync(wrapperPath, [
    'param([string] $SourceTarball, [switch] $ModifyPath, [string] $LockInstallJson)',
    'function Invoke-WebRequest { param([string] $Uri, [string] $OutFile, [switch] $UseBasicParsing)',
    "  if ($Uri -like 'https://github.com/oven-sh/bun/*/SHASUMS256.txt') { Copy-Item -LiteralPath $env:ELANOUS_TEST_BUN_CHECKSUMS -Destination $OutFile; return }",
    "  if ($Uri -like 'https://github.com/oven-sh/bun/*/bun-windows-x64.zip') { Copy-Item -LiteralPath $env:ELANOUS_TEST_BUN_GITHUB_ARCHIVE -Destination $OutFile; return }",
    '  throw "unexpected URL: $Uri"',
    '}',
    "function Expand-Archive { param([string] $LiteralPath, [string] $DestinationPath, [switch] $Force); New-Item -ItemType Directory -Force -Path $DestinationPath | Out-Null; $dst = Join-Path $DestinationPath 'bun.exe'; Copy-Item -LiteralPath $env:ELANOUS_TEST_GITHUB_BUN -Destination $dst; if ($env:OS -ne 'Windows_NT') { & chmod +x $dst } }",
    '$lockStream = $null',
    '$exitCode = 0',
    'try {',
    '  if ($LockInstallJson) {',
    "    if ($env:OS -ne 'Windows_NT') { & chmod 0444 $LockInstallJson }",
    "    $lockStream = [IO.File]::Open($LockInstallJson, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)",
    '  }',
    '  $global:LASTEXITCODE = 0',
    '  if ($ModifyPath) {',
    `    & ${quote(standaloneInstaller)} -Prefix ${quote(prefix)} -Source $SourceTarball`,
    '  } else {',
    `    & ${quote(standaloneInstaller)} -NoModifyPath -Prefix ${quote(prefix)} -Source $SourceTarball`,
    '  }',
    '  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { $exitCode = $LASTEXITCODE }',
    '} finally {',
    '  if ($lockStream) { $lockStream.Dispose() }',
    "  if ($LockInstallJson -and $env:OS -ne 'Windows_NT') { & chmod 0644 $LockInstallJson }",
    '}',
    'if ($exitCode -ne 0) { exit $exitCode }',
  ].join('\n'));

  return {
    home,
    prefix,
    localAppData,
    bunVersion,
    bunDir,
    bunExe,
    binDir,
    elanousShim,
    elnShim,
    oldVersionDir,
    currentLink,
    installJson,
    profilePath,
    oldProfileContent,
    oldShimContent,
    oldBunSentinel,
    wrapperPath,
    bunArchive,
    bunChecksums,
    newBunBinary,
  };
}

interface RunInstallerOptions {
  readonly failStep?: string;
  readonly modifyPath?: boolean;
  readonly allowUserPathStep?: boolean;
  readonly lockInstallJson?: boolean;
}

function runInstaller(fx: Ps1LockFixture, sourceTarball: string, failStepOrOpts?: string | RunInstallerOptions) {
  const opts: RunInstallerOptions = typeof failStepOrOpts === 'string' ? { failStep: failStepOrOpts } : (failStepOrOpts ?? {});
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fx.wrapperPath, '-SourceTarball', sourceTarball];
  if (opts.modifyPath) args.push('-ModifyPath');
  if (opts.lockInstallJson) args.push('-LockInstallJson', fx.installJson);
  const env = buildInstallerEnv(fx, opts);
  return spawnSync(powershell!, args, { cwd: fx.home, encoding: 'utf8', env });
}

function assertOldVersionRunnable(fx: Ps1LockFixture): void {
  expect(existsSync(fx.currentLink)).toBe(true);
  expect(realpathSync(fx.currentLink)).toBe(realpathSync(fx.oldVersionDir));
  expect(existsSync(join(fx.currentLink, 'node_modules', 'elanous', 'bin', 'elanous.mjs'))).toBe(true);
  expect(readFileSync(join(fx.currentLink, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), 'utf8')).toBe('console.log("0.4.17");\n');
  if (process.platform === 'win32') {
    const shimRun = spawnSync('cmd.exe', ['/d', '/c', fx.elanousShim], { encoding: 'utf8' });
    expect(shimRun.status, shimRun.stderr).toBe(0);
    expect(shimRun.stdout.trim()).toBe('0.4.17');
  }
}

describe('scripts/install.ps1 — real lock-safe replacement & transactional rollback', () => {
  test.skipIf(!powershell)('happy path replaces bun via rename-aside, swaps shims atomically, switches junction last, and writes cleanup manifest', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });
    const unrelated = join(fx.binDir, 'foo.old-123');
    writeFileSync(unrelated, 'keep-me');

    const res = runInstaller(fx, tarball);
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(stripBenignPowerShellWarnings(res.stderr)).not.toContain('ERROR:');

    const stepLines = res.stdout.split(/\r?\n/).filter((line) => line.startsWith('WIN-LOCK-STEP:'));
    const steps = stepLines.map((line) => line.split(/\s+/).slice(1, 3).join(':'));
    expect(steps).toEqual([
      'bun-rename-aside:ok',
      'bun-copy:ok',
      'shim-stage:ok',
      'shim-swap:ok',
      'shim-stage:ok',
      'shim-swap:ok',
      'junction-switch:ok',
    ]);

    expect(realpathSync(fx.currentLink)).toBe(realpathSync(join(fx.prefix, 'versions', '0.4.18')));
    expect(readFileSync(fx.bunExe, 'utf8')).not.toBe(fx.oldBunSentinel);
    expect(readdirSync(fx.bunDir).some((name) => /^bun\.exe\.old-\d+$/.test(name))).toBe(true);
    expect(readdirSync(fx.binDir).some((name) => /^elanous\.cmd\.old-\d+$/.test(name))).toBe(true);
    expect(readdirSync(fx.binDir).some((name) => /^eln\.cmd\.old-\d+$/.test(name))).toBe(true);

    const manifestPath = join(fx.prefix, 'update-aside-cleanup.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: string[] };
    expect(manifest.files.length).toBe(3);

    // Next startup cleanup removes only the 3 installer backups and preserves unrelated foo.old-123.
    const cleanup = cleanupWindowsOldUpdateFiles(
      { ...process.env, NODE_ENV: 'test', ELANOUS_INSTALL_PREFIX: fx.prefix, ELANOUS_HOME: fx.prefix, LOCALAPPDATA: fx.localAppData, HOME: fx.home },
      { platform: 'win32', home: fx.home },
    );
    expect(cleanup.removed.length).toBe(3);
    expect(cleanup.skipped).toEqual([]);
    expect(existsSync(manifestPath)).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
  }, 60_000);

  test.skipIf(!powershell)('junction-create failure restores current junction to previous version, rolls back bun and shims, and keeps old version runnable', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball, 'junction-create');
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('injected junction-create failure');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readlinkSync(fx.currentLink)).toBeTruthy();
    assertOldVersionRunnable(fx);
    expect(existsSync(join(fx.prefix, 'update-aside-cleanup.json'))).toBe(false);
  }, 60_000);

  test.skipIf(!powershell)('entrypoint-missing failure after bun replacement rolls back bun.exe and keeps old version runnable', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: false });

    const res = runInstaller(fx, tarball);
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: bun-rename-aside ok');
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('installed elanous entrypoint missing');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    assertOldVersionRunnable(fx);
  }, 60_000);

  test.skipIf(!powershell)('non-owned eln.cmd failure after bun replacement rolls back bun.exe and leaves foreign shim and old version intact', () => {
    const fx = createLockFixture({ nonOwnedElnShim: true });
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball);
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: bun-rename-aside ok');
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('not installer-owned');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe('@echo off\r\necho custom-user-eln\r\n');
    assertOldVersionRunnable(fx);
  }, 60_000);

  // WIN-KEEP-CHANGED-COMMAND-FILE — 12-23, a real Korean Windows: a line added to eln.cmd was gone after setup ran again.
  const copies = (fx: Ps1LockFixture) => readdirSync(fx.binDir).filter((name) => name.endsWith('.bak')).sort();
  const mine = (text: string) => `${text}rem my own line\r\n`;

  test.skipIf(!powershell)('a changed command file is copied beside itself before it is rewritten; an untouched one is not', () => {
    const fx = createLockFixture();
    const garbled = fx.oldShimContent.replace(process.execPath, 'C:\\Users\\???\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe');
    writeFileSync(fx.elanousShim, garbled); writeFileSync(fx.elnShim, mine(garbled));
    const run = runInstaller(fx, createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true }));
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    const kept = copies(fx);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^eln\.cmd\.\d{8}\.bak$/);
    expect(readFileSync(join(fx.binDir, kept[0]!), 'utf8')).toBe(mine(garbled));
    expect(readFileSync(fx.elnShim, 'utf8')).not.toContain('my own line');
    const said = run.stdout.split(/\r?\n/).filter((line) => line.includes('your copy is kept'));
    expect(said).toEqual([`eln.cmd had been changed; your copy is kept as ${kept[0]}`]);

    // changed again the same day: the first copy stays; the same change is not copied twice
    writeFileSync(fx.elnShim, `${mine(garbled)}rem two\r\n`); writeFileSync(fx.elanousShim, mine(garbled));
    for (const version of ['0.4.19', '0.4.20']) {
      if (version === '0.4.20') writeFileSync(fx.elnShim, mine(garbled));
      const again = runInstaller(fx, createTarball(fx.home, { version, includeEntrypoint: true }));
      expect(again.status, again.stderr).toBe(0);
    }
    const day = kept[0]!.slice(8, 16);
    expect(copies(fx)).toEqual([`elanous.cmd.${day}.bak`, `eln.cmd.${day}-2.bak`, `eln.cmd.${day}.bak`]);
    expect(readFileSync(join(fx.binDir, kept[0]!), 'utf8')).toBe(mine(garbled));
  }, 120_000);

  test.skipIf(!powershell)('no copy can be made → the changed file is not overwritten, and the reason is said', () => {
    const fx = createLockFixture();
    writeFileSync(fx.elnShim, mine(fx.oldShimContent));
    const installer = join(fx.home, 'standalone', 'install.ps1'), script = readFileSync(installer, 'utf8');
    const broken = script.replace('$stream = [IO.File]::Open($copy, [IO.FileMode]::CreateNew)', "throw [IO.IOException]::new('disk full')");
    expect(broken).not.toBe(script); writeFileSync(installer, broken);
    const run = runInstaller(fx, createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true }));
    expect(run.status).not.toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain('could not keep a copy of the changed eln.cmd, so it was not overwritten: IOException');
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(mine(fx.oldShimContent));
    expect(copies(fx)).toEqual([]); assertOldVersionRunnable(fx);
  }, 60_000);

  test.skipIf(!powershell)('eln-shim-swap failure rolls back bun.exe, elanous.cmd, and eln.cmd while keeping current on old version', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball, 'eln-shim-swap');
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('injected eln-shim-swap failure');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    assertOldVersionRunnable(fx);
  }, 60_000);

  // The profile is a convenience; the user PATH is what a new shell reads. A profile nobody can write used to take the whole install back.
  for (const cause of ['injected', 'read-only'] as const) test.skipIf(!powershell)(`a profile that cannot be written (${cause}) is said with its reason, stays as it was and does not stop the install`, () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });
    if (cause === 'read-only') chmodSync(fx.profilePath, 0o444);

    const res = runInstaller(fx, tarball, { ...(cause === 'injected' ? { failStep: 'path-profile' } : {}), modifyPath: true });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
    expect(res.stdout).not.toContain('WIN-LOCK-STEP: rollback');
    const said = res.stdout.split(/\r?\n/).find((line) => line.startsWith('WARN: PowerShell profile left as it was:'));
    expect(said).toContain(fx.profilePath);
    expect(said).toMatch(cause === 'injected' ? /injected path-profile failure/ : /denied/);
    expect(readFileSync(fx.profilePath, 'utf8')).toBe(fx.oldProfileContent);
    expect(realpathSync(fx.currentLink)).toBe(realpathSync(join(fx.prefix, 'versions', '0.4.18')));
    expect((JSON.parse(readFileSync(fx.installJson, 'utf8')) as { version: string }).version).toBe('0.4.18');
  }, 60_000);

  // The user-PATH step is Windows-registry only: on non-Windows pwsh, [Microsoft.Win32.Registry] is PlatformNotSupported.
  test.skipIf(!powershell || process.platform !== 'win32')('path-user-env failure rolls back profile PATH, bun.exe, shims, and current junction while keeping old version runnable', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball, { failStep: 'path-user-env', modifyPath: true, allowUserPathStep: true });
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: junction-switch ok');
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('injected path-user-env failure');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.profilePath, 'utf8')).toBe(fx.oldProfileContent);
    expect((JSON.parse(readFileSync(fx.installJson, 'utf8')) as { version: string }).version).toBe('0.4.17');
    expect(existsSync(join(fx.prefix, 'update-aside-cleanup.json'))).toBe(false);
    assertOldVersionRunnable(fx);
  }, 60_000);

  // WIN-ONBOARD-USER-PATH-EXPAND-SZ r1 must① — the user-PATH rollback runs only on a failure AFTER the user-PATH write:
  // `cleanup-manifest` (path-profile and path-user-env both fire before it). Real HKCU, so Windows only, restored in finally.
  for (const kind of ['String', 'ExpandString'] as const) {
    test.skipIf(!powershell || process.platform !== 'win32')(`cleanup-manifest failure restores an existing empty ${kind} user Path (value and kind)`, () => {
      const ps = (script: string, env: NodeJS.ProcessEnv = process.env) =>
        spawnSync(powershell!, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', env });
      // Lossless snapshot of the REAL user Path: kind + base64(UTF-8 raw) — no trim, trailing spaces and empty values survive.
      const read = () => {
        const r = ps("$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($null -eq $k) { 'none|'; exit 0 }; $v=$k.GetValue('Path',$null,'DoNotExpandEnvironmentNames'); if ($null -eq $v) { 'none|' } else { $k.GetValueKind('Path').ToString() + '|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$v)) }");
        if (r.status !== 0 || !/^(?:none|String|ExpandString)\|[A-Za-z0-9+/=]*\r?\n?$/.test(r.stdout)) throw new Error(`cannot snapshot HKCU Path: ${r.status} ${r.stdout} ${r.stderr}`);
        const [snapKind, b64 = ''] = r.stdout.replace(/\r?\n$/, '').split('|');
        return { kind: snapKind!, raw: Buffer.from(b64, 'base64').toString('utf8') };
      };
      const before = read();
      try {
        expect(ps(`[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment').SetValue('Path', '', '${kind}')`).status).toBe(0);
        const fx = createLockFixture();
        const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });
        const res = runInstaller(fx, tarball, { failStep: 'cleanup-manifest', modifyPath: true, allowUserPathStep: true });
        expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
        expect(stripBenignPowerShellWarnings(res.stderr)).toContain('injected cleanup-manifest failure');
        expect(read()).toEqual({ kind, raw: '' });
      } finally {
        // Restore exactly (raw via base64 so an empty or space-ended value survives the env hop), then prove it.
        const restore = before.kind === 'none'
          ? "[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment').DeleteValue('Path', $false)"
          : `$b=$env:ELN_T_B64; $v=if ($b) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) } else { '' }; [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment').SetValue('Path', $v, '${before.kind}')`;
        const restored = ps(restore, { ...process.env, ELN_T_B64: Buffer.from(before.raw, 'utf8').toString('base64') });
        const after = read();
        if (restored.status !== 0 || after.kind !== before.kind || after.raw !== before.raw) {
          // eslint-disable-next-line no-unsafe-finally
          throw new Error(`HKCU Path NOT restored — before ${JSON.stringify(before)} · after ${JSON.stringify(after)} · rc ${restored.status} ${restored.stderr}`);
        }
      }
    }, 60_000);
  }

  test.skipIf(!powershell)('cleanup-manifest failure rolls back prefix install.json, bun.exe, shims, and current junction while keeping old version runnable', () => {
    const fx = createLockFixture();
    const oldInstallJsonContent = readFileSync(fx.installJson, 'utf8');
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball, 'cleanup-manifest');
    expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(1);
    expect(res.stdout).toContain('WIN-LOCK-STEP: junction-switch ok');
    expect(res.stdout).toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('injected cleanup-manifest failure');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.installJson, 'utf8')).toBe(oldInstallJsonContent);
    expect((JSON.parse(readFileSync(fx.installJson, 'utf8')) as { version: string }).version).toBe('0.4.17');
    expect(existsSync(join(fx.prefix, 'update-aside-cleanup.json'))).toBe(false);
    assertOldVersionRunnable(fx);
  }, 60_000);

  test.skipIf(!powershell)('locked prefix install.json during rollback emits rollback partial <path>, exits non-zero, and still restores junction, shims, and bun.exe', () => {
    const fx = createLockFixture();
    const tarball = createTarball(fx.home, { version: '0.4.18', includeEntrypoint: true });

    const res = runInstaller(fx, tarball, { lockInstallJson: true });
    expect(res.status, `${res.stdout}\n${res.stderr}`).not.toBe(0);
    expect(res.stdout).toContain(`WIN-LOCK-STEP: rollback partial ${fx.installJson}`);
    expect(res.stdout).not.toContain('WIN-LOCK-STEP: rollback rolled-back');
    expect(stripBenignPowerShellWarnings(res.stderr)).toContain('failed to write prefix install.json');

    expect(readFileSync(fx.bunExe, 'utf8')).toBe(fx.oldBunSentinel);
    expect(readFileSync(fx.elanousShim, 'utf8')).toBe(fx.oldShimContent);
    expect(readFileSync(fx.elnShim, 'utf8')).toBe(fx.oldShimContent);
    expect(existsSync(join(fx.prefix, 'update-aside-cleanup.json'))).toBe(false);
    assertOldVersionRunnable(fx);
  }, 60_000);
});

describe('scripts/install.ps1 — transaction commit ordering contract', () => {
  test('marks transaction committed only after profile PATH, user PATH, install.json, and cleanup manifest succeed', () => {
    const source = readFileSync(installerSourcePath, 'utf8');
    const profilePathIdx = source.indexOf('Add-Content -LiteralPath $profilePath');
    const userPathIdx = source.indexOf('Set-ElanousUserPathValue @{ Exists = $true; Raw = $nextUserPath; Kind = $userPath.Kind }');
    const installJsonIdx = source.indexOf("Join-Path $Prefix 'install.json'");
    const manifestIdx = source.indexOf('Write-AsideCleanupManifest $Prefix $asideToClean');
    const commitIdx = source.indexOf('$script:installTxCommitted = $true');

    expect(profilePathIdx).toBeGreaterThan(-1);
    expect(userPathIdx).toBeGreaterThan(-1);
    expect(installJsonIdx).toBeGreaterThan(-1);
    expect(manifestIdx).toBeGreaterThan(-1);
    expect(commitIdx).toBeGreaterThan(-1);

    expect(profilePathIdx).toBeLessThan(commitIdx);
    expect(userPathIdx).toBeLessThan(commitIdx);
    expect(installJsonIdx).toBeGreaterThan(userPathIdx);
    expect(installJsonIdx).toBeLessThan(commitIdx);
    expect(manifestIdx).toBeGreaterThan(userPathIdx);
    expect(manifestIdx).toBeLessThan(commitIdx);
  });

  test('routes every WIN-LOCK-STEP line through Write-LockStep ([Console]::Out.WriteLine) so swap functions return a single hashtable', () => {
    const source = readFileSync(installerSourcePath, 'utf8');

    // No Write-Output may emit WIN-LOCK-STEP (that pollutes function return pipelines and hides stdout).
    const writeOutputStepLines = source.split(/\r?\n/).filter((line) => /Write-Output.*WIN-LOCK-STEP/.test(line));
    expect(writeOutputStepLines).toEqual([]);

    // Helper must write directly to stdout via [Console]::Out.WriteLine and be the sole WIN-LOCK-STEP formatter.
    const helperMatch = source.match(/function Write-LockStep\([^\r\n]*\)\s*\{[\s\S]*?\r?\n\}/);
    expect(helperMatch).not.toBeNull();
    expect(helperMatch![0]).toContain('[Console]::Out.WriteLine("WIN-LOCK-STEP: $Step $Status $Target")');
    expect(helperMatch![0]).not.toContain('Write-Output');

    const winLockStepLiteralLines = source.split(/\r?\n/).filter((line) => line.includes('WIN-LOCK-STEP:'));
    expect(winLockStepLiteralLines).toEqual([
      '  [Console]::Out.WriteLine("WIN-LOCK-STEP: $Step $Status $Target")',
    ]);

    // Functions whose return values are captured into $script:*Swap must not emit via Write-Output.
    const bunSwapFn = source.match(/function Install-BinaryWithRenameAside\([^\r\n]*\)\s*\{[\s\S]*?\r?\n\}/);
    const shimSwapFn = source.match(/function Set-ShimAtomic\([^\r\n]*\)\s*\{[\s\S]*?\r?\n\}/);
    expect(bunSwapFn).not.toBeNull();
    expect(shimSwapFn).not.toBeNull();
    expect(bunSwapFn![0]).not.toContain('Write-Output');
    expect(shimSwapFn![0]).not.toContain('Write-Output');
    expect(bunSwapFn![0]).toContain("Write-LockStep 'bun-rename-aside' 'ok' $aside");
    expect(bunSwapFn![0]).toContain("Write-LockStep 'bun-copy' 'ok' $Destination");
    expect(shimSwapFn![0]).toContain("Write-LockStep 'shim-stage' 'ok' $tmp");
    expect(shimSwapFn![0]).toContain("Write-LockStep 'shim-swap' 'ok' $Path");

    // Non-returning steps (junction-switch and rollback) also use the same helper to preserve execution order.
    expect(source).toContain("Write-LockStep 'junction-switch' 'ok' $currentLink");
    expect(source).toContain("Write-LockStep 'rollback' 'rolled-back' $rollbackTarget");

    // All three swap call sites enforce a single [hashtable] state object (rejecting accidental array output).
    expect(source).toContain('$script:bunSwap = [hashtable](Install-BinaryWithRenameAside $bunExecutable $bunDest)');
    expect(source).toContain('$script:elanousShimSwap = [hashtable](Set-ShimAtomic $shimPath $shimContent)');
    expect(source).toContain('$script:elnShimSwap = [hashtable](Set-ShimAtomic $elnShim $shimContent)');
  });

  test('snapshots prefix install.json before mutation and restores or removes it in Invoke-InstallRollback on cleanup-manifest failure', () => {
    const source = readFileSync(installerSourcePath, 'utf8');

    const rollbackFn = source.match(/function Invoke-InstallRollback\s*\{[\s\S]*?\r?\n\}/);
    expect(rollbackFn).not.toBeNull();
    expect(rollbackFn![0]).toContain('$script:prefixInstallJsonModified');
    expect(rollbackFn![0]).toContain('$script:prefixInstallJsonExistedBefore');
    expect(rollbackFn![0]).toContain('[IO.File]::WriteAllText($script:prefixInstallJsonPath, $script:prefixInstallJsonContentBefore)');
    expect(rollbackFn![0]).toContain('Remove-Item -LiteralPath $script:prefixInstallJsonPath');
    expect(rollbackFn![0]).toContain("Write-LockStep 'rollback' 'partial'");
    expect(rollbackFn![0]).toContain('$failedPaths.Add($script:prefixInstallJsonPath)');

    const manifestFn = source.match(/function Write-AsideCleanupManifest\([^\r\n]*\)\s*\{[\s\S]*?\r?\n\}/);
    expect(manifestFn).not.toBeNull();
    expect(manifestFn![0]).toContain("$env:ELANOUS_TEST_FAIL_STEP -eq 'cleanup-manifest'");

    const snapshotIdx = source.indexOf('$script:prefixInstallJsonContentBefore = Read-Text $script:prefixInstallJsonPath');
    const writeIdx = source.indexOf("Join-Path $Prefix 'install.json'");
    expect(snapshotIdx).toBeGreaterThan(-1);
    expect(writeIdx).toBeGreaterThan(snapshotIdx);
  });
});

describe('findPowerShell — Windows Store AppExecLink & candidate fallback', () => {
  test('uses WindowsApps pwsh.exe alias from where.exe directly without realpath when execution succeeds', () => {
    const aliasPath = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    let realpathCalls = 0;

    const found = findPowerShell({
      platform: 'win32',
      spawn: (command, args) => {
        calls.push({ command, args });
        if (command === 'where.exe' && args[0] === 'pwsh.exe') {
          return { status: 0, stdout: `${aliasPath}\r\n` };
        }
        if (command === aliasPath) {
          return { status: 0, stdout: '' };
        }
        return { status: 1, stdout: '' };
      },
      realpath: (target) => {
        realpathCalls += 1;
        const err = new Error(`EACCES: permission denied, stat '${target}'`) as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      },
    });

    expect(found).toBe(aliasPath);
    expect(realpathCalls).toBe(0);
    expect(calls[0]).toEqual({ command: 'where.exe', args: ['pwsh.exe'] });
    expect(calls[1]?.command).toBe(aliasPath);
  });

  test('falls back to powershell.exe when pwsh.exe candidate fails to execute', () => {
    const brokenPwsh = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    const winPs = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const probed: string[] = [];

    const found = findPowerShell({
      platform: 'win32',
      spawn: (command, args) => {
        if (command === 'where.exe' && args[0] === 'pwsh.exe') {
          return { status: 0, stdout: `${brokenPwsh}\r\n` };
        }
        if (command === 'where.exe' && args[0] === 'powershell.exe') {
          return { status: 0, stdout: `${winPs}\r\n` };
        }
        probed.push(command);
        if (command === brokenPwsh) {
          return { status: null, stdout: '', error: new Error('spawn EACCES') };
        }
        if (command === winPs) {
          return { status: 0, stdout: '' };
        }
        return { status: 1, stdout: '' };
      },
      realpath: () => {
        throw new Error('realpath should not be called on win32');
      },
    });

    expect(found).toBe(winPs);
    expect(probed).toEqual([brokenPwsh, winPs]);
  });

  test('tries subsequent where.exe paths for pwsh.exe before falling back to powershell.exe', () => {
    const brokenAlias = 'C:\\Users\\tester\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe';
    const workingPwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    const probed: string[] = [];

    const found = findPowerShell({
      platform: 'win32',
      spawn: (command, args) => {
        if (command === 'where.exe' && args[0] === 'pwsh.exe') {
          return { status: 0, stdout: `${brokenAlias}\r\n${workingPwsh}\r\n` };
        }
        probed.push(command);
        if (command === brokenAlias) {
          return { status: 1, stdout: '' };
        }
        if (command === workingPwsh) {
          return { status: 0, stdout: '' };
        }
        return { status: 1, stdout: '' };
      },
      realpath: () => {
        throw new Error('realpath should not be called on win32');
      },
    });

    expect(found).toBe(workingPwsh);
    expect(probed).toEqual([brokenAlias, workingPwsh]);
  });

  test('keeps POSIX which + realpath behavior unchanged', () => {
    const calls: Array<{ command: string; args: readonly string[] }> = [];
    const found = findPowerShell({
      platform: 'darwin',
      spawn: (command, args) => {
        calls.push({ command, args });
        if (command === 'which' && args[0] === 'pwsh') {
          return { status: 0, stdout: '/opt/homebrew/bin/pwsh\n' };
        }
        return { status: 1, stdout: '' };
      },
      realpath: (target) => `${target}-resolved`,
    });

    expect(found).toBe('/opt/homebrew/bin/pwsh-resolved');
    expect(calls).toEqual([{ command: 'which', args: ['pwsh'] }]);
  });
});

describe('scripts/install-ps1-lock.test.ts — PowerShell named-arg invocation & benign WARNING stderr', () => {
  test('wrapper invokes install.ps1 with named PowerShell parameters instead of positional array splatting', () => {
    const fx = createLockFixture();
    const wrapperSource = readFileSync(fx.wrapperPath, 'utf8');

    // Array splatting (@('-Prefix', ...)) binds elements positionally in PS 5.1 & pwsh 7,
    // spilling the prefix path into $RemainingArgs and failing with exit 2 ("unknown argument").
    expect(wrapperSource).not.toMatch(/@\(\s*'-Prefix'/);
    expect(wrapperSource).not.toMatch(/@\(\s*'-NoModifyPath'/);
    expect(wrapperSource).toContain(`-Prefix '${fx.prefix.replace(/'/g, "''")}' -Source $SourceTarball`);
    expect(wrapperSource).toContain(`-NoModifyPath -Prefix '${fx.prefix.replace(/'/g, "''")}' -Source $SourceTarball`);
  });

  test('install.ps1 declares named -Prefix, -Source, and -NoModifyPath parameters for PS 5.1 and pwsh 7 -File binding', () => {
    const source = readFileSync(installerSourcePath, 'utf8');
    expect(source).toMatch(/param\(\s*\[string\]\s*\$Prefix,\s*\[string\]\s*\$Source,/);
    expect(source).toContain('[switch] $NoModifyPath');
  });

  test('ignores benign pwsh startup WARNING lines on stderr while preserving installer ERROR lines', () => {
    const onedriveWarning = "WARNING: PowerShell 구성 파일 'C:\\Users\\tester\\OneDrive\\문서\\PowerShell\\powershell.config.json' 읽을 수 없습니다 … 기본 설정으로 대체합니다.";
    expect(stripBenignPowerShellWarnings(`${onedriveWarning}\r\n`)).toBe('');
    expect(stripBenignPowerShellWarnings(`${onedriveWarning}\r\nERROR: injected junction-create failure\r\n`)).toBe(
      'ERROR: injected junction-create failure',
    );
  });

  test('strips Windows mixed-case Path when isolating PATH for runInstaller', () => {
    const fx = createLockFixture();
    const env = buildInstallerEnv(
      fx,
      {},
      { SystemRoot: 'C:\\Windows', Path: 'C:\\Users\\tester\\.bun\\bin;C:\\Windows\\System32' },
      'win32',
    );
    expect(env.PATH).toBe('C:\\Windows\\System32');
    expect('Path' in env).toBe(false);
  });
});
