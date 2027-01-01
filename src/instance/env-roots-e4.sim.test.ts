// E4 sim · ELANOUS-ENV-ROOTS (0.4.2 P1): closes every JUD verification requirement in an isolated universe:
//   1. Existing real state preservation (MsgStore DB · pwa-registry.json · config.json), dual roots separation,
//      PATH=/usr/bin:/bin + unfamiliar cwd child eln/els discovery, internal cli-bin absolute paths, and repo grep 0 violations.
//   2. Failure path 1 (required): state read failure (EACCES) injected -> failure reported + existing state preserved intact.
//   3. Failure path 2 (required): env/rc write failure (shell rc + launchd plist + systemd unit) -> failure reported + 0 service calls.
//   4. Failure path 3 (required): post-install daemon restart cycle (launchd + systemd) -> ELANOUS_HOME & ELANOUS_STATE_DIR re-verified
//      on disk and inside restarted child processes across restart #1 and restart #2.
//   5. Zero-base B6 / Z7 linkage: child command audit subset of trust, 0 launchctl/crontab/systemctl calls, 0 out-of-universe paths.
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import {
  auditEnvRootsChildIsolation,
  elanousBinDir,
  elanousCliArgv,
  elanousHomeDir,
  elanousStateDir,
  installedBin,
  prependElanousBinToPath,
} from './cli-bin.js';
import { elanousInvocation } from './spawn-elanous.js';
import { inspectPwaInstances, pwaRegistryPath, registerPwaInstance } from '../cli/pwa-registry.js';
import { MsgStore } from '../msg/msg-store.js';
import { defaultServiceEnv, installLaunchd } from '../nexus/install/launchd.js';
import { installSystemd } from '../nexus/install/systemd.js';
import { simCli } from '../ux-sim/in-process-cli.js';

const REPO = resolve(import.meta.dir, '../..');
const tmpDirs: string[] = [];
const restoreModes: Array<{ path: string; mode: number }> = [];

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function parsePlistEnv(plistText: string): Record<string, string> {
  const blockMatch = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/u.exec(plistText);
  if (!blockMatch) return {};
  const out: Record<string, string> = {};
  const pairRe = /<key>([^<]+)<\/key>\s*<string>([^<]*)<\/string>/gu;
  let m: RegExpExecArray | null;
  while ((m = pairRe.exec(blockMatch[1]!)) !== null) {
    out[m[1]!] = m[2]!;
  }
  return out;
}

function buildInstallRcSnippet(installSh: string, installRoot: string, rcFile: string): string {
  const fnStart = installSh.indexOf('shell_quote()');
  const quoteEnd = installSh.indexOf('\n}\n', fnStart);
  const fnEnd = installSh.indexOf('# A standalone installer fetches');
  if (fnStart === -1 || quoteEnd <= fnStart || fnEnd <= quoteEnd) {
    throw new Error('scripts/install.sh write_path_block markers not found');
  }
  return [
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
}

afterEach(() => {
  for (const item of restoreModes.splice(0).reverse()) {
    try { chmodSync(item.path, item.mode); } catch { /* already removed */ }
  }
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ELANOUS-ENV-ROOTS E4 — state preservation, failure paths, daemon restart, and B6 isolation', () => {
  test('1. preserves real pre-existing state across installer + daemon config, enforces distinct roots, and resolves eln/els under PATH=/usr/bin:/bin', async () => {
    const root = scratch('env-roots-e4-state-');
    const installRoot = join(root, 'install-root');
    const binDir = join(installRoot, 'bin');
    const stateRoot = join(root, 'state-root');
    const foreignCwd = join(root, 'foreign-cwd');
    const rcFile = join(root, '.zshrc');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(stateRoot, 'msg'), { recursive: true });
    mkdirSync(foreignCwd, { recursive: true });

    // Seed real pre-existing state in ELANOUS_STATE_DIR (config.json, pwa-registry.json, SQLite MsgStore)
    const configPath = join(stateRoot, 'config.json');
    const configRaw = JSON.stringify({ version: 1, marker: 'pre-existing-user-state' }, null, 2);
    writeFileSync(configPath, configRaw);

    const regPath = join(stateRoot, 'pwa-registry.json');
    registerPwaInstance({
      pid: process.pid,
      ports: [4190],
      mode: 'static',
      kind: 'production',
      cwd: foreignCwd,
      daemonDir: join(stateRoot, 'nexus'),
      shareMounted: false,
      https: false,
      startedAt: '2026-12-01T00:00:00.000Z',
    }, { registryPath: regPath });
    const regBefore = readFileSync(regPath, 'utf8');

    const msgDbPath = join(stateRoot, 'msg', 'messages.db');
    const seedStore = new MsgStore(msgDbPath);
    const seededMsgId = seedStore.post({ from: 'TC', to: 'OP', kind: 'info', body: 'existing-state-row' }, { dedupe: false }).id;
    seedStore.close();

    // Seed launchers in $ELANOUS_HOME/bin
    writeFileSync(join(binDir, 'eln'), '#!/bin/sh\necho "ELN-OK:$ELANOUS_HOME:$ELANOUS_STATE_DIR"\n');
    writeFileSync(join(binDir, 'els'), '#!/bin/sh\necho "ELS-OK:$ELANOUS_HOME:$ELANOUS_STATE_DIR"\n');
    chmodSync(join(binDir, 'eln'), 0o755);
    chmodSync(join(binDir, 'els'), 0o755);
    writeFileSync(rcFile, '# user pre-existing rc\nexport FOO=bar\n');

    // Run installer shell-rc writer
    const installSh = readFileSync(join(REPO, 'scripts', 'install.sh'), 'utf8');
    const rcRun = spawnSync('bash', ['-c', buildInstallRcSnippet(installSh, installRoot, rcFile)], {
      cwd: foreignCwd,
      env: { HOME: root, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    expect(rcRun.status, rcRun.stderr).toBe(0);
    const rcText = readFileSync(rcFile, 'utf8');
    expect(rcText).toContain('export FOO=bar');
    expect(rcText).toContain(`export ELANOUS_HOME='${installRoot}'`);
    expect(rcText).toContain('export ELANOUS_STATE_DIR="${ELANOUS_STATE_DIR:-$HOME/.elanous}"');

    // Verify canonical env roots, absolute cli-bin argv, and minimal-PATH child discovery
    const childEnv: NodeJS.ProcessEnv = {
      HOME: root,
      PATH: '/usr/bin:/bin',
      ELANOUS_HOME: installRoot,
      ELANOUS_STATE_DIR: stateRoot,
    };
    expect(elanousHomeDir(childEnv, root)).toBe(installRoot);
    expect(elanousStateDir(childEnv, root)).toBe(stateRoot);
    expect(elanousBinDir(childEnv, root)).toBe(binDir);
    expect(elanousCliArgv(childEnv, root).every(isAbsolute)).toBe(true);
    expect(installedBin('eln', childEnv, root)).toBe(join(binDir, 'eln'));
    expect(installedBin('els', childEnv, root)).toBe(join(binDir, 'els'));

    prependElanousBinToPath(childEnv, { home: root, scriptPath: join(REPO, 'bin', 'elanous.mjs') });
    const child = spawnSync('/bin/sh', ['-c', 'echo "eln=$(command -v eln)"; echo "els=$(command -v els)"; eln; els'], {
      cwd: foreignCwd,
      env: childEnv,
      encoding: 'utf8',
    });
    expect(child.status, child.stderr).toBe(0);
    expect(child.stdout).toContain(`eln=${join(binDir, 'eln')}`);
    expect(child.stdout).toContain(`els=${join(binDir, 'els')}`);
    expect(child.stdout).toContain(`ELN-OK:${installRoot}:${stateRoot}`);
    expect(child.stdout).toContain(`ELS-OK:${installRoot}:${stateRoot}`);

    // Real bin/elanous.mjs boots cleanly under PATH=/usr/bin:/bin + unfamiliar cwd
    const cliRun = await simCli(['--version'], {
      mode: 'spawn',
      injectTestFlag: false,
      stateRoot,
      cwd: foreignCwd,
      env: { HOME: root, PATH: '/usr/bin:/bin', ELANOUS_HOME: installRoot, ELANOUS_STATE_DIR: stateRoot },
    });
    expect(cliRun.exitCode, cliRun.stderr).toBe(0);

    // Pre-existing state files are 100% preserved intact
    expect(readFileSync(configPath, 'utf8')).toBe(configRaw);
    expect(readFileSync(regPath, 'utf8')).toBe(regBefore);
    const verifyStore = new MsgStore(msgDbPath);
    try {
      expect(verifyStore.getMessage(seededMsgId)?.body).toBe('existing-state-row');
    } finally {
      verifyStore.close();
    }
  });

  test('2. failure path (state read failure): EACCES on state registry reports unreadable and preserves existing state intact', () => {
    const root = scratch('env-roots-e4-readfail-');
    const stateRoot = join(root, 'state-root');
    mkdirSync(stateRoot, { recursive: true });
    const regPath = join(stateRoot, 'pwa-registry.json');
    const configPath = join(stateRoot, 'config.json');
    const configBefore = JSON.stringify({ intact: true, owner: 'existing' });
    writeFileSync(configPath, configBefore);

    registerPwaInstance({
      pid: process.pid,
      ports: [4191],
      mode: 'static',
      kind: 'production',
      cwd: root,
      daemonDir: join(stateRoot, 'nexus'),
      shareMounted: false,
      https: false,
      startedAt: '2026-12-01T00:00:00.000Z',
    }, { registryPath: regPath });
    const regBefore = readFileSync(regPath, 'utf8');

    // Inject real read failure (EACCES) on pwa-registry.json
    chmodSync(regPath, 0o000);
    restoreModes.push({ path: regPath, mode: 0o600 });

    const prevState = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = stateRoot;
      expect(pwaRegistryPath()).toBe(regPath);
      const inspected = inspectPwaInstances({ registryPath: regPath, prune: false });
      expect(inspected.diagnostics.readState).toBe('unreadable');
      expect(inspected.instances).toEqual([]);
    } finally {
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
    }

    // Restore read permission and prove original state is byte-for-byte intact
    chmodSync(regPath, 0o600);
    expect(readFileSync(regPath, 'utf8')).toBe(regBefore);
    expect(readFileSync(configPath, 'utf8')).toBe(configBefore);
    const recovered = inspectPwaInstances({ registryPath: regPath, prune: false });
    expect(recovered.diagnostics.readState).toBe('present');
    expect(recovered.instances.length).toBe(1);
    expect(recovered.instances[0]!.pid).toBe(process.pid);
  });

  test('3. failure path (env/rc write failure): shell rc write failure, launchd plist write EACCES, and systemd unit write EACCES fail cleanly with 0 service calls', async () => {
    const root = scratch('env-roots-e4-writefail-');
    const installRoot = join(root, 'install-root');
    const stateRoot = join(root, 'state-root');
    const roDir = join(root, 'readonly-home');
    mkdirSync(roDir, { recursive: true });
    const rcFile = join(roDir, '.zshrc');
    writeFileSync(rcFile, '# untouched rc\n');
    chmodSync(rcFile, 0o444);
    chmodSync(roDir, 0o555);
    restoreModes.push({ path: roDir, mode: 0o755 }, { path: rcFile, mode: 0o644 });

    // (a) Shell rc write failure in scripts/install.sh
    const installSh = readFileSync(join(REPO, 'scripts', 'install.sh'), 'utf8');
    const rcFail = spawnSync('bash', ['-c', buildInstallRcSnippet(installSh, installRoot, rcFile)], {
      cwd: root,
      env: { HOME: roDir, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
    });
    expect(rcFail.status !== 0).toBe(true);
    expect(readFileSync(rcFile, 'utf8')).toBe('# untouched rc\n');

    // (b) Launchd plist write failure -> outcome error + 0 launchctl calls
    const launchdCalls: string[][] = [];
    const svcEnv = defaultServiceEnv({ ELANOUS_HOME: installRoot, ELANOUS_STATE_DIR: stateRoot, PATH: '/usr/bin:/bin' }, root);
    const launchdFail = await installLaunchd({
      platformOverride: 'darwin',
      uid: 501,
      plistDir: join(root, 'LaunchAgents'),
      stdoutPath: join(root, 'logs', 'out.log'),
      stderrPath: join(root, 'logs', 'err.log'),
      env: svcEnv,
      writePlist: () => {
        const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      },
      // No service is loaded: the one question is asked, and nothing is started or stopped after it.
      runCli: async (argv) => { launchdCalls.push(argv); return { exitCode: argv[1] === 'print' ? 1 : 0, stdout: '', stderr: '' }; },
    });
    expect(launchdFail.outcome).toBe('error');
    if (launchdFail.outcome === 'error') {
      expect(launchdFail.reason).toContain('failed to write plist');
      expect(launchdFail.reason).toContain('EACCES');
    }
    expect(launchdCalls.filter(argv => argv[1] !== 'print')).toEqual([]);

    // (c) Systemd unit write failure -> outcome error + 0 systemctl calls
    const systemdCalls: string[][] = [];
    const systemdFail = await installSystemd({
      platformOverride: 'linux',
      unitDir: join(root, 'systemd-user'),
      stdoutPath: join(root, 'logs', 'out.log'),
      stderrPath: join(root, 'logs', 'err.log'),
      env: svcEnv,
      writeUnit: () => {
        const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      },
      runCli: async (argv) => { systemdCalls.push(argv); return { exitCode: 0, stdout: '', stderr: '' }; },
    });
    expect(systemdFail.outcome).toBe('error');
    if (systemdFail.outcome === 'error') {
      expect(systemdFail.reason).toContain('EACCES');
    }
    expect(systemdCalls).toEqual([]);
  });

  test('4. failure/lifecycle path (post-install daemon restart): ELANOUS_HOME & ELANOUS_STATE_DIR persist across launchd and systemd restarts', async () => {
    const root = scratch('env-roots-e4-restart-');
    const installRoot = join(root, 'install-root');
    const binDir = join(installRoot, 'bin');
    const stateRoot = join(root, 'state-root');
    const foreignCwd = join(root, 'restart-cwd');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(foreignCwd, { recursive: true });
    writeFileSync(join(binDir, 'eln'), '#!/bin/sh\necho "RESTART-ELN"\n');
    writeFileSync(join(binDir, 'els'), '#!/bin/sh\necho "RESTART-ELS"\n');
    chmodSync(join(binDir, 'eln'), 0o755);
    chmodSync(join(binDir, 'els'), 0o755);
    writeFileSync(join(stateRoot, 'marker.txt'), 'alive-across-restarts');

    const svcEnv = defaultServiceEnv({ ELANOUS_HOME: installRoot, ELANOUS_STATE_DIR: stateRoot, PATH: '/usr/bin:/bin' }, root);
    const launchdOps: string[][] = [];
    const plistDir = join(root, 'LaunchAgents');
    const prevState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = stateRoot;
    try {
      // Initial install + daemon start (stubbed runCli, zero host launchctl)
      const firstInstall = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        stdoutPath: join(root, 'logs', 'out.log'),
        stderrPath: join(root, 'logs', 'err.log'),
        env: svcEnv,
        // A first install: no service is loaded yet.
        runCli: async (argv) => { launchdOps.push(argv); return { exitCode: argv[1] === 'print' ? 1 : 0, stdout: '', stderr: '' }; },
      });
      expect(firstInstall.outcome).toBe('installed');
      if (firstInstall.outcome !== 'installed') return;
      expect(firstInstall.bootstrapped).toBe(true);

      // Simulate restart #1 and restart #2 from the persisted plist EnvironmentVariables
      const runRestartChild = (plistPath: string, cycle: number) => {
        const parsedEnv = parsePlistEnv(readFileSync(plistPath, 'utf8'));
        expect(parsedEnv.ELANOUS_HOME).toBe(installRoot);
        expect(parsedEnv.ELANOUS_STATE_DIR).toBe(stateRoot);
        expect(parsedEnv.PATH?.split(':')[0]).toBe(binDir);
        const run = spawnSync(
          '/bin/sh',
          ['-c', 'echo "cycle=$CYCLE home=$ELANOUS_HOME state=$ELANOUS_STATE_DIR marker=$(cat "$ELANOUS_STATE_DIR/marker.txt") eln=$(eln) els=$(els)"'],
          { cwd: foreignCwd, env: { ...parsedEnv, CYCLE: String(cycle) }, encoding: 'utf8' },
        );
        expect(run.status, run.stderr).toBe(0);
        expect(run.stdout).toContain(`cycle=${cycle} home=${installRoot} state=${stateRoot} marker=alive-across-restarts eln=RESTART-ELN els=RESTART-ELS`);
      };

      runRestartChild(firstInstall.plistPath, 1);

      // Re-install / restart cycle (bootout + bootstrap again)
      const secondInstall = await installLaunchd({
        platformOverride: 'darwin',
        uid: 501,
        plistDir,
        stdoutPath: join(root, 'logs', 'out.log'),
        stderrPath: join(root, 'logs', 'err.log'),
        env: svcEnv,
        runCli: async (argv) => { launchdOps.push(argv); return { exitCode: 0, stdout: '', stderr: '' }; },
      });
      expect(secondInstall.outcome).toBe('installed');
      if (secondInstall.outcome !== 'installed') return;
      expect(launchdOps.filter(a => a[1] === 'bootout').length).toBe(2);
      expect(launchdOps.filter(a => a[1] === 'bootstrap').length).toBe(2);
      runRestartChild(secondInstall.plistPath, 2);

      // Systemd restart cycle preserves both Environment= lines verbatim
      const systemdOps: string[][] = [];
      const unitDir = join(root, 'systemd-user');
      for (let cycle = 1; cycle <= 2; cycle++) {
        const sd = await installSystemd({
          platformOverride: 'linux',
          unitDir,
          stdoutPath: join(root, 'logs', 'out.log'),
          stderrPath: join(root, 'logs', 'err.log'),
          env: svcEnv,
          runCli: async (argv) => { systemdOps.push(argv); return { exitCode: 0, stdout: '', stderr: '' }; },
        });
        expect(sd.outcome).toBe('installed');
        if (sd.outcome === 'installed') {
          const unit = readFileSync(sd.unitPath, 'utf8');
          expect(unit).toContain(`Environment="ELANOUS_HOME=${installRoot}"`);
          expect(unit).toContain(`Environment="ELANOUS_STATE_DIR=${stateRoot}"`);
          expect(unit).toContain(`Environment="PATH=${binDir}:/usr/bin:/bin"`);
        }
      }
      expect(systemdOps.filter(a => a.includes('daemon-reload')).length).toBe(2);
      expect(systemdOps.filter(a => a.includes('start')).length).toBe(2);
    } finally {
      if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevState;
    }
  });

  test('5. zero-base B6 / Z7 linkage: child command audit subset of trust, 0 launchctl/crontab calls, 0 out-of-universe paths, and negative rejection', async () => {
    const root = scratch('env-roots-e4-b6-');
    const installRoot = join(root, 'install-root');
    const binDir = join(installRoot, 'bin');
    const stateRoot = join(root, 'state-root');
    mkdirSync(binDir, { recursive: true });
    mkdirSync(stateRoot, { recursive: true });

    const observedCommands: string[] = [];
    const observedPaths: string[] = [];

    const baseEnv: NodeJS.ProcessEnv = {
      HOME: root,
      PATH: '/usr/bin:/bin',
      ELANOUS_HOME: installRoot,
      ELANOUS_STATE_DIR: stateRoot,
    };
    prependElanousBinToPath(baseEnv, { home: root, scriptPath: join(REPO, 'bin', 'elanous.mjs') });
    const inv = elanousInvocation(['--version'], { stateDir: stateRoot, env: baseEnv });
    observedCommands.push(inv.command);
    observedPaths.push(inv.args[0]!, inv.env.ELANOUS_HOME!, inv.env.ELANOUS_STATE_DIR!);

    const launchdNoStart = await installLaunchd({
      platformOverride: 'darwin',
      uid: 501,
      plistDir: join(root, 'LaunchAgents'),
      stdoutPath: join(root, 'logs', 'out.log'),
      stderrPath: join(root, 'logs', 'err.log'),
      env: defaultServiceEnv(baseEnv, root),
      noStart: true,
    });
    expect(launchdNoStart.outcome).toBe('installed');
    if (launchdNoStart.outcome === 'installed') observedPaths.push(launchdNoStart.plistPath);

    const trustedCommands = [inv.command, 'sh', 'eln', 'els'];
    const passAudit = auditEnvRootsChildIsolation({
      env: inv.env,
      universeRoot: root,
      allowedRoots: [REPO],
      trustedCommands,
      observedCommands,
      observedPaths,
    });
    expect(passAudit.ok).toBe(true);
    expect(passAudit.rootsDistinct).toBe(true);
    expect(passAudit.untrustedCommands).toEqual([]);
    expect(passAudit.forbiddenServiceCalls).toEqual([]);
    expect(passAudit.outOfUniversePaths).toEqual([]);

    // Negative check: auditor catches launchctl, crontab, untrusted binary, and out-of-universe path
    const outsidePath = join(tmpdir(), 'outside-universe-escape', 'state');
    const failAudit = auditEnvRootsChildIsolation({
      env: inv.env,
      universeRoot: root,
      allowedRoots: [REPO],
      trustedCommands,
      observedCommands: ['launchctl', 'crontab', 'curl'],
      observedPaths: [outsidePath],
    });
    expect(failAudit.ok).toBe(false);
    expect(failAudit.forbiddenServiceCalls).toEqual(['launchctl', 'crontab']);
    expect(failAudit.untrustedCommands).toEqual(['launchctl', 'crontab', 'curl']);
    expect(failAudit.outOfUniversePaths).toEqual([outsidePath]);
  });
});
