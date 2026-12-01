// RAIL-ISOLATED-ARTIFACT staging verification through the canonical updater path:
// runUpdateThroughRailLedger → runUpdateForInstallation → runSelfUpdate → installDevBuild.
// Zero production paths touched; zero unconditional exit 78; covers normal artifact, build failure,
// digest mismatch, disallowed build host, lock contention, install failure rollback, and non-blocking legacy path.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runUpdateThroughRailLedger, type SelfUpdateDeps } from './self-update.js';
import { sha256File, type IsolatedArtifactPort } from './rail-isolated-artifact.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'rail-isolated-artifact-'));
  dirs.push(root);
  const checkout = join(root, 'checkout');
  const installRoot = join(root, 'install');
  const stagingRoot = join(root, 'staging');
  const stateRoot = join(root, 'state');
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  mkdirSync(join(installRoot, 'versions', '0.4.1-dev.000000000000', 'node_modules', 'elanous', 'bin'), { recursive: true });
  mkdirSync(stateRoot, { recursive: true });

  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.2' }));
  writeFileSync(join(checkout, 'scripts', 'install.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  execFileSync('git', ['init', '-q'], { cwd: checkout });
  execFileSync('git', ['config', 'user.email', 'sim@example.test'], { cwd: checkout });
  execFileSync('git', ['config', 'user.name', 'Sim'], { cwd: checkout });
  execFileSync('git', ['add', '.'], { cwd: checkout });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: checkout });
  const targetSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();

  // Seed prior active installation (for rollback verification)
  const priorVersion = '0.4.1-dev.000000000000';
  writeFileSync(join(installRoot, 'versions', priorVersion, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// prior\n');
  symlinkSync(`versions/${priorVersion}`, join(installRoot, 'current'));
  const priorRecord = { version: '0.4.1', commit: '0'.repeat(40), versionDir: `versions/${priorVersion}`, channel: 'dev' };
  writeFileSync(join(installRoot, 'install.json'), `${JSON.stringify(priorRecord, null, 2)}\n`);

  const ledger = {
    stateRoot,
    env: { ELANOUS_ACTOR: 'OP' },
    isTty: () => false,
  };
  const quietOut = { log: () => {}, error: () => {} };

  /** Synthetic installer that mimics `scripts/install.sh` writing a real candidate versionDir and install.json. */
  const makeInstaller = (opts: { fail?: boolean; capturedEnv?: Record<string, string>[] } = {}): SelfUpdateDeps['run'] =>
    (_cmd, _args, _cwd, runOpts) => {
      if (runOpts?.env) opts.capturedEnv?.push({ ...runOpts.env });
      const nextVersion = `0.4.2-dev.${targetSha.slice(0, 12)}`;
      const nextDir = join(installRoot, 'versions', nextVersion);
      mkdirSync(join(nextDir, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(nextDir, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// next\n');
      if (opts.fail) {
        // Simulate partial mutation (moving install.json before failing) to prove rollback restores prior bytes.
        writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.2', commit: targetSha, versionDir: `versions/${nextVersion}` }));
        return { status: 1, stderr: 'simulated install.sh failure', stdout: '' };
      }
      writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.2', commit: targetSha, versionDir: `versions/${nextVersion}`, channel: 'dev' }));
      rmSync(join(installRoot, 'current'), { force: true });
      symlinkSync(`versions/${nextVersion}`, join(installRoot, 'current'));
      return { status: 0, stderr: '', stdout: 'installed' };
    };

  return { root, checkout, installRoot, stagingRoot, stateRoot, targetSha, priorVersion, priorRecord, ledger, quietOut, makeInstaller };
}

test('1. normal isolated artifact: allowed host build → sha256 verified → canonical updater installs target SHA', async () => {
  const fx = makeFixture();
  const capturedEnv: Record<string, string>[] = [];
  const adapter: IsolatedArtifactPort = {
    allowedBuildHosts: ['sim-builder-1'],
    buildHost: 'sim-builder-1',
    stagingRoot: fx.stagingRoot,
    build: ({ targetSha, workDir }) => {
      const archivePath = join(workDir, 'dist.tar');
      writeFileSync(archivePath, `elanous-artifact:${targetSha}\n`);
      return { exitCode: 0, commit: targetSha, archivePath, sha256: sha256File(archivePath) };
    },
  };
  const res = await runUpdateThroughRailLedger(
    { from: fx.checkout, dev: true, skipPwaBuild: true, json: true },
    {
      ledger: fx.ledger,
      checkout: {
        installRoot: fx.installRoot,
        out: fx.quietOut,
        notice: () => {},
        kickDocsIndex: () => {},
        run: fx.makeInstaller({ capturedEnv }),
        isolatedArtifact: adapter,
      },
    },
  );
  expect(res.exitCode).toBe(0);
  expect(res.installedVersion).toBe(`0.4.2-dev.${fx.targetSha.slice(0, 12)}`);
  expect(res.reason).toContain('isolated-artifact');
  expect(capturedEnv).toHaveLength(1);
  expect(capturedEnv[0]!.ELANOUS_ISOLATED_ARTIFACT_COMMIT).toBe(fx.targetSha);
  expect(existsSync(capturedEnv[0]!.ELANOUS_ISOLATED_ARTIFACT_PATH!)).toBe(true);
  expect(sha256File(capturedEnv[0]!.ELANOUS_ISOLATED_ARTIFACT_PATH!)).toBe(capturedEnv[0]!.ELANOUS_ISOLATED_ARTIFACT_SHA256);
  const active = JSON.parse(readFileSync(join(fx.stagingRoot, 'active.json'), 'utf8')) as { targetSha: string; sha256: string; buildHost: string };
  expect(active.targetSha).toBe(fx.targetSha);
  expect(active.buildHost).toBe('sim-builder-1');
  expect(existsSync(join(fx.stagingRoot, '.artifact-stage.lock'))).toBe(false);
});

test('2. build failure, digest mismatch, disallowed host, and lock contention stop before updater and preserve prior install', async () => {
  const fx = makeFixture();
  let updaterCalls = 0;
  const countingRun: SelfUpdateDeps['run'] = (...args) => { updaterCalls++; return fx.makeInstaller()!(...args); };
  const priorInstallJson = readFileSync(join(fx.installRoot, 'install.json'), 'utf8');

  const runWith = (adapter: IsolatedArtifactPort) => runUpdateThroughRailLedger(
    { from: fx.checkout, dev: true, skipPwaBuild: true, json: true },
    {
      ledger: fx.ledger,
      checkout: { installRoot: fx.installRoot, out: fx.quietOut, notice: () => {}, kickDocsIndex: () => {}, run: countingRun, isolatedArtifact: adapter },
    },
  );

  // (a) Build failure
  const buildFail = await runWith({
    allowedBuildHosts: ['sim-builder-1'], buildHost: 'sim-builder-1', stagingRoot: fx.stagingRoot,
    build: () => ({ exitCode: 2, commit: fx.targetSha, archivePath: '', sha256: '', detail: 'bun build failed' }),
  });
  expect(buildFail.exitCode).toBe(1);
  expect(buildFail.reason).toContain('build-failed');

  // (b) Digest mismatch (tampered artifact)
  const digestFail = await runWith({
    allowedBuildHosts: ['sim-builder-1'], buildHost: 'sim-builder-1', stagingRoot: fx.stagingRoot,
    build: ({ targetSha, workDir }) => {
      const archivePath = join(workDir, 'tampered.tar');
      writeFileSync(archivePath, 'tampered-bytes');
      return { exitCode: 0, commit: targetSha, archivePath, sha256: 'f'.repeat(64) };
    },
  });
  expect(digestFail.exitCode).toBe(1);
  expect(digestFail.reason).toContain('digest-mismatch');

  // (c) Disallowed build host (refuses unapproved HQ build)
  let disallowedBuildCalled = false;
  const hostFail = await runWith({
    allowedBuildHosts: ['sim-builder-1'], buildHost: 'sim-hq-host', stagingRoot: fx.stagingRoot,
    build: () => { disallowedBuildCalled = true; throw new Error('must not build on disallowed host'); },
  });
  expect(hostFail.exitCode).toBe(1);
  expect(hostFail.reason).toContain('host-disallowed');
  expect(disallowedBuildCalled).toBe(false);

  // (d) Lock contention (live PID holds staging lock)
  mkdirSync(fx.stagingRoot, { recursive: true });
  writeFileSync(join(fx.stagingRoot, '.artifact-stage.lock'), `${process.pid}\n`);
  const lockFail = await runWith({
    allowedBuildHosts: ['sim-builder-1'], buildHost: 'sim-builder-1', stagingRoot: fx.stagingRoot,
    build: () => { throw new Error('must not run under lock contention'); },
    pidAlive: () => true,
  });
  expect(lockFail.exitCode).toBe(1);
  expect(lockFail.reason).toContain('lock-contention');
  rmSync(join(fx.stagingRoot, '.artifact-stage.lock'), { force: true });

  expect(updaterCalls).toBe(0);
  expect(readlinkSync(join(fx.installRoot, 'current'))).toBe(`versions/${fx.priorVersion}`);
  expect(readFileSync(join(fx.installRoot, 'install.json'), 'utf8')).toBe(priorInstallJson);
});

test('3. install failure rolls back BOTH installRoot and staging active manifest atomically', async () => {
  const fx = makeFixture();
  mkdirSync(fx.stagingRoot, { recursive: true });
  const priorActive = JSON.stringify({ schema: 'rail-isolated-artifact/1', targetSha: '0'.repeat(40), sha256: 'e'.repeat(64) });
  writeFileSync(join(fx.stagingRoot, 'active.json'), priorActive);
  const priorInstallJson = readFileSync(join(fx.installRoot, 'install.json'), 'utf8');

  let stagedPath = '';
  const capturedEnv: Record<string, string>[] = [];
  const res = await runUpdateThroughRailLedger(
    { from: fx.checkout, dev: true, skipPwaBuild: true, json: true },
    {
      ledger: fx.ledger,
      checkout: {
        installRoot: fx.installRoot,
        out: fx.quietOut,
        notice: () => {},
        kickDocsIndex: () => {},
        run: fx.makeInstaller({ fail: true, capturedEnv }),
        isolatedArtifact: {
          allowedBuildHosts: ['sim-builder-1'],
          buildHost: 'sim-builder-1',
          stagingRoot: fx.stagingRoot,
          build: ({ targetSha, workDir }) => {
            const archivePath = join(workDir, 'good.tar');
            writeFileSync(archivePath, `valid:${targetSha}\n`);
            return { exitCode: 0, commit: targetSha, archivePath, sha256: sha256File(archivePath) };
          },
        },
      },
    },
  );
  expect(res.exitCode).toBe(1);
  expect(res.reason).toContain('dev 설치 실패');
  expect(capturedEnv).toHaveLength(1);
  stagedPath = capturedEnv[0]!.ELANOUS_ISOLATED_ARTIFACT_PATH!;
  // Staged candidate removed, staging active.json restored, installRoot current + install.json restored, lock released
  expect(existsSync(stagedPath)).toBe(false);
  expect(readFileSync(join(fx.stagingRoot, 'active.json'), 'utf8')).toBe(priorActive);
  expect(readlinkSync(join(fx.installRoot, 'current'))).toBe(`versions/${fx.priorVersion}`);
  expect(readFileSync(join(fx.installRoot, 'install.json'), 'utf8')).toBe(priorInstallJson);
  expect(existsSync(join(fx.stagingRoot, '.artifact-stage.lock'))).toBe(false);
});

test('4. existing operating updater path stays non-blocking when isolatedArtifact adapter is not wired', async () => {
  const fx = makeFixture();
  const res = await runUpdateThroughRailLedger(
    { from: fx.checkout, dev: true, skipPwaBuild: true, json: true },
    {
      ledger: fx.ledger,
      checkout: {
        installRoot: fx.installRoot,
        out: fx.quietOut,
        notice: () => {},
        kickDocsIndex: () => {},
        run: fx.makeInstaller(),
      },
    },
  );
  expect(res.exitCode).toBe(0);
  expect(res.installedVersion).toBe(`0.4.2-dev.${fx.targetSha.slice(0, 12)}`);
  expect(readlinkSync(join(fx.installRoot, 'current'))).toBe(`versions/0.4.2-dev.${fx.targetSha.slice(0, 12)}`);
});
