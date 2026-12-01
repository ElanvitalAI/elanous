// ELANOUS-ENV-ROOTS (0.4.1 P1) verification:
//   1. PATH=/usr/bin:/bin + unfamiliar cwd: child spawned by eln finds both `eln` and `els` via $ELANOUS_HOME/bin.
//   2. Full-repo audit: ELANOUS_HOME has ONE meaning (install root only, 0 misuses as state/ledger/registry root).
//   3. Installer & daemon test universe: install.sh shell-rc block + wrapper, launchd plist, and systemd unit
//      all record ELANOUS_HOME (install root), ELANOUS_STATE_DIR (state root), and PATH with $ELANOUS_HOME/bin.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  elanousBinDir,
  elanousHomeDir,
  elanousStateDir,
  installedBin,
  prependElanousBinToPath,
} from './cli-bin.js';
import { defaultServiceEnv, installLaunchd } from '../nexus/install/launchd.js';
import { installSystemd } from '../nexus/install/systemd.js';
import { pwaRegistryPath } from '../cli/pwa-registry.js';
import { resolveDeclarativeSources } from '../plugin-declarative/discovery.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const REPO = resolve(import.meta.dir, '../..');
const tmpDirs: string[] = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.git' || entry === 'dist' || entry === 'out') continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (/\.(?:[cm]?[jt]sx?|sh)$/u.test(entry)) out.push(full);
  }
  return out;
}

describe('ELANOUS-ENV-ROOTS — canonical install & state roots', () => {
  test('1. PATH=/usr/bin:/bin + unfamiliar cwd: eln startup prepends its own bin dir so spawned children find eln & els', async () => {
    const root = scratch('env-roots-child-');
    const installRoot = join(root, 'install-prefix');
    const binDir = join(installRoot, 'bin');
    const stateRoot = join(root, 'state-root');
    const foreignCwd = join(root, 'unfamiliar-cwd');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(foreignCwd, { recursive: true });

    writeFileSync(join(binDir, 'eln'), '#!/bin/sh\necho "ELN-FOUND"\n');
    writeFileSync(join(binDir, 'els'), '#!/bin/sh\necho "ELS-FOUND"\n');
    chmodSync(join(binDir, 'eln'), 0o755);
    chmodSync(join(binDir, 'els'), 0o755);

    const env: NodeJS.ProcessEnv = {
      HOME: root,
      PATH: '/usr/bin:/bin',
      ELANOUS_HOME: installRoot,
      ELANOUS_STATE_DIR: stateRoot,
    };
    const nextPath = prependElanousBinToPath(env, { home: root, scriptPath: join(REPO, 'bin', 'elanous.mjs') });
    expect(nextPath.split(':')[0]).toBe(binDir);
    // Idempotent second call does not duplicate binDir.
    expect(prependElanousBinToPath(env, { home: root, scriptPath: join(REPO, 'bin', 'elanous.mjs') })).toBe(nextPath);
    expect(installedBin('eln', env, root)).toBe(join(binDir, 'eln'));
    expect(installedBin('els', env, root)).toBe(join(binDir, 'els'));

    // Spawn a real child shell under the minimal PATH=/usr/bin:/bin + unfamiliar cwd after startup PATH prepend.
    const child = spawnSync(
      '/bin/sh',
      ['-c', 'echo "eln=$(command -v eln)"; echo "els=$(command -v els)"; eln; els'],
      { cwd: foreignCwd, env, encoding: 'utf8' },
    );
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain(`eln=${join(binDir, 'eln')}`);
    expect(child.stdout).toContain(`els=${join(binDir, 'els')}`);
    expect(child.stdout).toContain('ELN-FOUND');
    expect(child.stdout).toContain('ELS-FOUND');

    // Also prove real bin/elanous.mjs boots cleanly under PATH=/usr/bin:/bin from an unfamiliar cwd (via simCli).
    const cliRun = await simCli(['--version'], {
      mode: 'spawn',
      injectTestFlag: false,
      stateRoot,
      cwd: foreignCwd,
      env: { HOME: root, PATH: '/usr/bin:/bin', ELANOUS_HOME: installRoot, ELANOUS_STATE_DIR: stateRoot },
    });
    expect(cliRun.exitCode, cliRun.stderr).toBe(0);
    expect(cliRun.stdout.trim().length > 0).toBe(true);
  });

  test('2. ELANOUS_HOME has ONE meaning across the entire repo (0 state-root misuses)', () => {
    const stateMisusePattern = /ELANOUS_HOME[^\n]*(?:\.elanous['"`]|pwa-registry|ledgerRoot)/u;
    const violations: string[] = [];
    for (const rootDir of [join(REPO, 'src'), join(REPO, 'scripts'), join(REPO, 'bin')]) {
      for (const file of walkFiles(rootDir)) {
        if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue;
        const lines = readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, idx) => {
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) return;
          if (stateMisusePattern.test(line)) {
            violations.push(`${file.slice(REPO.length + 1)}:${idx + 1}: ${trimmed}`);
          }
        });
      }
    }
    expect(violations).toEqual([]);

    // Runtime check: pwaRegistryPath & resolveDeclarativeSources honor ELANOUS_STATE_DIR, never ELANOUS_HOME.
    const root = scratch('env-roots-meaning-');
    const installRoot = join(root, 'install');
    const stateRoot = join(root, 'state');
    const prevHome = process.env.ELANOUS_HOME;
    const prevState = process.env.ELANOUS_STATE_DIR;
    const prevConfig = process.env.ELANOUS_CONFIG_DIR;
    try {
      process.env.ELANOUS_HOME = installRoot;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      delete process.env.ELANOUS_CONFIG_DIR;
      expect(elanousHomeDir()).toBe(installRoot);
      expect(elanousStateDir()).toBe(stateRoot);
      expect(elanousBinDir()).toBe(join(installRoot, 'bin'));
      expect(pwaRegistryPath()).toBe(join(stateRoot, 'pwa-registry.json'));
      const decl = resolveDeclarativeSources({ env: { ELANOUS_HOME: installRoot, ELANOUS_STATE_DIR: stateRoot }, cwd: root, home: root });
      expect(decl.user).toBe(stateRoot);
    } finally {
      if (prevHome === undefined) delete process.env.ELANOUS_HOME; else process.env.ELANOUS_HOME = prevHome;
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
      if (prevConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = prevConfig;
    }
  });

  test('3. installer test universe: install.sh shell rc + wrapper, launchd plist, and systemd unit record ELANOUS_HOME & ELANOUS_STATE_DIR', async () => {
    const root = scratch('env-roots-installer-');
    const installRoot = join(root, 'custom-install');
    const stateRoot = join(root, 'custom-state');
    const rcFile = join(root, '.zshrc');
    writeFileSync(rcFile, '# existing shell rc\n');

    // (a) Verify scripts/install.sh shell-rc managed block & wrapper lines directly in an isolated shell sub-run.
    const installSh = readFileSync(join(REPO, 'scripts', 'install.sh'), 'utf8');
    expect(installSh).toContain('ENV_HOME_LINE="export ELANOUS_HOME=');
    expect(installSh).toContain('ENV_STATE_LINE=\'export ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}"\'');
    expect(installSh).toContain('[ -n "${ELANOUS_HOME:-}" ] || export ELANOUS_HOME=');
    expect(installSh).toContain('[ -n "${ELANOUS_STATE_DIR:-}" ] || export ELANOUS_STATE_DIR="$HOME/.elanous"');

    // Execute the exact write_path_block function from scripts/install.sh in an isolated temp shell rc file.
    const fnStart = installSh.indexOf('shell_quote()');
    const quoteEnd = installSh.indexOf('\n}\n', fnStart);
    const fnEnd = installSh.indexOf('# A standalone installer fetches');
    expect(fnStart !== -1 && quoteEnd > fnStart && fnEnd > quoteEnd).toBe(true);
    const snippet = [
      'set -eu',
      installSh.slice(fnStart, quoteEnd + 2),
      `PREFIX=${JSON.stringify(installRoot)}`,
      `STARTUP=${JSON.stringify(rcFile)}`,
      "MARKER_START='# >>> elanous installer PATH >>>'",
      "MARKER_END='# <<< elanous installer PATH <<<'",
      'ENV_HOME_LINE="export ELANOUS_HOME=$(shell_quote "$PREFIX")"',
      'ENV_STATE_LINE=\'export ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}"\'',
      'PATH_LINE="export PATH=$(shell_quote "$PREFIX/bin"):\\"\\$PATH\\""',
      installSh.slice(installSh.indexOf('write_path_block()'), fnEnd),
      'write_path_block "$STARTUP" 0',
    ].join('\n');
    const rcRun = spawnSync('bash', ['-c', snippet], { cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
    expect(rcRun.status, rcRun.stderr).toBe(0);
    const rcText = readFileSync(rcFile, 'utf8');
    expect(rcText).toContain(`export ELANOUS_HOME='${installRoot}'`);
    expect(rcText).toContain('export ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}"');
    expect(rcText).toContain(`export PATH='${installRoot}/bin':"$PATH"`);

    // (b) Verify launchd plist and systemd unit both record ELANOUS_HOME, ELANOUS_STATE_DIR, and PATH with $ELANOUS_HOME/bin.
    const prevHome = process.env.ELANOUS_HOME;
    const prevState = process.env.ELANOUS_STATE_DIR;
    const prevPath = process.env.PATH;
    const prevCache = process.env.ELANOUS_KEY_CACHE_DIR;
    try {
      process.env.ELANOUS_HOME = installRoot;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      process.env.PATH = '/usr/bin:/bin';
      process.env.ELANOUS_KEY_CACHE_DIR = join(root, 'key-cache');

      const svcEnv = defaultServiceEnv(process.env, root);
      expect(svcEnv.ELANOUS_HOME).toBe(installRoot);
      expect(svcEnv.ELANOUS_STATE_DIR).toBe(stateRoot);
      expect(svcEnv.PATH?.split(':')[0]).toBe(join(installRoot, 'bin'));

      const plistDir = join(root, 'LaunchAgents');
      const launchdRes = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        stdoutPath: join(root, 'logs', 'out.log'),
        stderrPath: join(root, 'logs', 'err.log'),
        noStart: true,
      });
      expect(launchdRes.outcome).toBe('installed');
      if (launchdRes.outcome === 'installed') {
        const plist = readFileSync(launchdRes.plistPath, 'utf8');
        expect(plist).toContain('<key>ELANOUS_HOME</key>');
        expect(plist).toContain(`<string>${installRoot}</string>`);
        expect(plist).toContain('<key>ELANOUS_STATE_DIR</key>');
        expect(plist).toContain(`<string>${stateRoot}</string>`);
        expect(plist).toContain(`${join(installRoot, 'bin')}:/usr/bin:/bin`);
      }

      const unitDir = join(root, 'systemd-user');
      const systemdRes = await installSystemd({
        platformOverride: 'linux',
        unitDir,
        stdoutPath: join(root, 'logs', 'out.log'),
        stderrPath: join(root, 'logs', 'err.log'),
        noStart: true,
        runCli: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      });
      expect(systemdRes.outcome).toBe('installed');
      if (systemdRes.outcome === 'installed') {
        const unit = readFileSync(systemdRes.unitPath, 'utf8');
        expect(unit).toContain(`Environment="ELANOUS_HOME=${installRoot}"`);
        expect(unit).toContain(`Environment="ELANOUS_STATE_DIR=${stateRoot}"`);
        expect(unit).toContain(`Environment="PATH=${join(installRoot, 'bin')}:/usr/bin:/bin"`);
      }
    } finally {
      if (prevHome === undefined) delete process.env.ELANOUS_HOME; else process.env.ELANOUS_HOME = prevHome;
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
      if (prevPath === undefined) delete process.env.PATH; else process.env.PATH = prevPath;
      if (prevCache === undefined) delete process.env.ELANOUS_KEY_CACHE_DIR; else process.env.ELANOUS_KEY_CACHE_DIR = prevCache;
    }
  });
});
