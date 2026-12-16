// WIN-UPDATE-FILE-LOCK — TypeScript self-update & startup cleanup proof via win32 OS-boundary doubles:
//   WIN-UPDATE-FILE-LOCK       verified stop-verify (image + startTime) -> real self-update Windows branch + step row parsing -> next-start manifest/allowlist .old-<pid> cleanup (unrelated foo.old-123 preserved)
//   WIN-UPDATE-FILE-LOCK-EDGES stop-verify timeout (0 changes) · PID reuse mismatch (0 kills, abort) · installer rollback trace propagation · locked .old-* + foo.old-123 startup cleanup (0 error lines)
// Note: scripts/install.ps1's own replacement & rollback logic is tested by real PowerShell execution in scripts/install-ps1-lock.test.ts (test.skipIf(!powershell)).
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  createWindowsStopProbe,
  loadWinUpdateFileLockPolicy,
  runUpdateForInstallation,
} from '../../../cli/self-update.js';
import { prependElanousBinToPath } from '../../../instance/cli-bin.js';
import type { SimWorldScenario } from '../types.js';

const PWSH_EXE = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
const INSTALL_PS1_PATH = new URL('../../../../scripts/install.ps1', import.meta.url);
const FAKE_INSTALLER_PID = 4242;
const DAEMON_STARTED_AT = '2026-12-15T10:00:00.000Z';
const DAEMON_STARTED_AT_MS = Date.parse(DAEMON_STARTED_AT);

interface InstallFixture {
  readonly root: string;
  readonly prefix: string;
  readonly localAppData: string;
  readonly bunDir: string;
  readonly bunExe: string;
  readonly binDir: string;
  readonly elanousShim: string;
  readonly elnShim: string;
  readonly oldVersionDir: string;
  readonly newVersionDir: string;
  readonly currentLink: string;
  readonly installJson: string;
  readonly runtimeJson: string;
  readonly cliRoot: string;
  readonly source: string;
}

function createInstallFixture(): InstallFixture {
  const root = mkdtempSync(join(tmpdir(), 'eln-win-file-lock-'));
  const prefix = join(root, 'prefix');
  const localAppData = join(root, 'LocalAppData');
  const bunDir = join(localAppData, 'Elanous', 'runtime', 'bun', '1.4.2');
  const binDir = join(prefix, 'bin');
  const oldVersionDir = join(prefix, 'versions', '0.4.17');
  const newVersionDir = join(prefix, 'versions', '0.4.18');
  const oldEntryDir = join(oldVersionDir, 'node_modules', 'elanous', 'bin');
  const nexusStateDir = join(root, 'state', 'nexus');
  mkdirSync(bunDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(oldEntryDir, { recursive: true });
  mkdirSync(nexusStateDir, { recursive: true });

  const bunExe = join(bunDir, 'bun.exe');
  const elanousShim = join(binDir, 'elanous.cmd');
  const elnShim = join(binDir, 'eln.cmd');
  const currentLink = join(prefix, 'current');
  const installJson = join(prefix, 'install.json');
  const runtimeJson = join(nexusStateDir, 'runtime.json');
  const source = 'https://example.invalid/releases/download/v0.4.17/elanous.tgz';

  // ps1-encoding: not-ps1 mock Bun binary
  writeFileSync(bunExe, 'bun-binary-0.4.17');
  const oldShim = `@echo off\r\nrem elanous-wrapper\r\n"${bunExe}" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n`;
  // ps1-encoding: not-ps1 elanous batch shim
  writeFileSync(elanousShim, oldShim);
  // ps1-encoding: not-ps1 eln batch shim
  writeFileSync(elnShim, oldShim);
  // ps1-encoding: not-ps1 package JSON fixture
  writeFileSync(join(oldVersionDir, 'node_modules', 'elanous', 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.17' }));
  // ps1-encoding: not-ps1 JavaScript CLI stub
  writeFileSync(join(oldEntryDir, 'elanous.mjs'), 'console.log("0.4.17");\n');
  symlinkSync(oldVersionDir, currentLink);
  // ps1-encoding: not-ps1 initial install JSON
  writeFileSync(installJson, JSON.stringify({ version: '0.4.17', versionDir: 'versions/0.4.17', source }));

  return {
    root,
    prefix,
    localAppData,
    bunDir,
    bunExe,
    binDir,
    elanousShim,
    elnShim,
    oldVersionDir,
    newVersionDir,
    currentLink,
    installJson,
    runtimeJson,
    cliRoot: join(currentLink, 'node_modules', 'elanous'),
    source,
  };
}

function makeFakeEnv(fx: InstallFixture): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: 'test',
    ProgramFiles: 'C:\\Program Files',
    SystemRoot: 'C:\\Windows',
    LOCALAPPDATA: fx.localAppData,
    ELANOUS_INSTALL_PREFIX: fx.prefix,
    ELANOUS_HOME: fx.prefix,
    HOME: fx.root,
    PATH: 'C:\\Windows\\System32',
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-UPDATE-FILE-LOCK',
    title: 'Windows self-update verifies daemon identity & stop, records installer lock steps, and cleans only installer-owned .old-* files on next startup',
    async run(ctx) {
      const ps1 = readFileSync(INSTALL_PS1_PATH, 'utf8');
      const policy = loadWinUpdateFileLockPolicy();
      assert.equal(policy.asidePrefix, '.old-');
      assert.equal(policy.stopVerifyTimeoutMs, 15_000);

      const fx = createInstallFixture();
      try {
        const fakeEnv = makeFakeEnv(fx);
        // ps1-encoding: not-ps1 daemon runtime JSON
        writeFileSync(fx.runtimeJson, JSON.stringify({ pid: 7711, startedAt: DAEMON_STARTED_AT }));
        const unrelatedOld = join(fx.binDir, 'foo.old-123');
        // ps1-encoding: not-ps1 unrelated cleanup sentinel
        writeFileSync(unrelatedOld, 'user-unrelated-file');

        let daemonAlive = true;
        let clockMs = 0;
        const stopRequestedPids: number[] = [];
        const installerCommands: Array<{ cmd: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];

        const probe = createWindowsStopProbe({
          prefix: fx.prefix,
          policy,
          runtimePaths: [fx.runtimeJson],
          expectedBunPaths: [fx.bunExe],
          isPidAlive: (pid) => pid === 7711 && daemonAlive,
          inspectProcess: (pid) => (pid === 7711 ? { executablePath: fx.bunExe, startedAtMs: DAEMON_STARTED_AT_MS - 1_000 } : null),
          killPid: (pid) => {
            stopRequestedPids.push(pid);
            daemonAlive = false;
          },
          now: () => clockMs,
        });

        const result = await runUpdateForInstallation(
          { version: '0.4.18' },
          {
            cliRoot: fx.cliRoot,
            release: {
              os: 'win32',
              releaseBase: 'https://example.invalid/releases',
              shell: { env: fakeEnv, existsSync: (p) => p === PWSH_EXE },
              out: { log() {}, error() {} },
              kickDocsIndex() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
              isReleaseRunActive: () => false,
              wait: async (ms: number) => { clockMs += ms; },
              fetchInstaller: async () => ps1,
              windowsStop: probe,
              // C1 OS-boundary double: verifies PowerShell invocation, BOM temp script, and PATH construction.
              // Installer internal replacement ordering (rename->copy->shim->junction) is proven by C2 (scripts/install-ps1-lock.test.ts).
              run: (cmd, args, _cwd, _input, env) => {
                installerCommands.push({ cmd, args, env });
                const scriptFile = args[args.indexOf('-File') + 1]!;
                assert.equal(readFileSync(scriptFile, 'utf8'), '\uFEFF' + ps1);
                const bunAside = `${fx.bunExe}.old-${FAKE_INSTALLER_PID}`;
                const elanousAside = `${fx.elanousShim}.old-${FAKE_INSTALLER_PID}`;
                const elnAside = `${fx.elnShim}.old-${FAKE_INSTALLER_PID}`;
                // ps1-encoding: not-ps1 old Bun binary
                writeFileSync(bunAside, 'old-bun');
                // ps1-encoding: not-ps1 old elanous shim
                writeFileSync(elanousAside, 'old-elanous-shim');
                // ps1-encoding: not-ps1 old eln shim
                writeFileSync(elnAside, 'old-eln-shim');
                // ps1-encoding: not-ps1 cleanup manifest JSON
                writeFileSync(
                  join(fx.prefix, 'update-aside-cleanup.json'),
                  JSON.stringify({ version: 1, files: [bunAside, elanousAside, elnAside] }),
                );
                // ps1-encoding: not-ps1 updated install JSON
                writeFileSync(fx.installJson, JSON.stringify({ version: '0.4.18', versionDir: 'versions/0.4.18', source: fx.source }));
                return {
                  status: 0,
                  stderr: '',
                  stdout: [
                    'Installed elanous 0.4.18',
                    'WIN-LOCK-STEP: unknown-step ok ignored-line',
                    `WIN-LOCK-STEP: junction-switch ok ${fx.currentLink}`,
                  ].join('\n'),
                };
              },
            },
          },
        );

        assert.equal(result.exitCode, 0, result.reason);
        assert.equal(result.installedVersion, '0.4.18');
        assert.deepEqual(stopRequestedPids, [7711], 'only the identity-verified daemon pid is asked to stop');
        assert.equal(installerCommands.length, 1);
        const invoked = installerCommands[0]!;
        assert.equal(invoked.cmd, PWSH_EXE);
        assert.equal(invoked.args.includes('-NoProfile'), true);
        assert.equal(invoked.args.includes('-NonInteractive'), true);
        assert.equal(invoked.args.includes('-Prefix'), true);
        assert.equal(invoked.args[invoked.args.indexOf('-Prefix') + 1], fx.prefix);
        assert.equal(invoked.args.includes('-NoModifyPath'), true);
        assert.equal(invoked.env?.PATH?.split(';')[0], dirname(process.execPath), 'win32 PATH must prepend Bun directory');

        // C1 step-row recording/forwarding: TS records stop-verify first, then forwards valid protocol rows while dropping non-protocol noise.
        const recordedSteps = result.winFileLockSteps ?? [];
        assert.equal(recordedSteps.length, 2);
        assert.equal(recordedSteps[0]?.step, 'stop-verify');
        assert.equal(recordedSteps[0]?.status, 'ok');
        assert.equal(recordedSteps[0]?.target, 'pid:7711');
        assert.deepEqual(recordedSteps[1], {
          step: 'junction-switch',
          status: 'ok',
          target: fx.currentLink,
        });

        // Next startup cleans only installer-created .old-<pid> backups and preserves unrelated foo.old-123.
        const startupErrors: string[] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => { startupErrors.push(args.map(String).join(' ')); };
        try {
          prependElanousBinToPath(fakeEnv, {
            home: fx.root,
            scriptPath: join(fx.newVersionDir, 'node_modules', 'elanous', 'bin', 'elanous.mjs'),
            platform: 'win32',
            execPath: fx.bunExe,
          });
        } finally {
          console.error = originalError;
        }

        assert.deepEqual(startupErrors, []);
        const remainingOwnedOld = [
          ...readdirSync(fx.bunDir).filter((name) => /^bun\.exe\.old-\d+$/.test(name)),
          ...readdirSync(fx.binDir).filter((name) => /^(?:elanous|eln)\.cmd\.old-\d+$/.test(name)),
        ];
        assert.deepEqual(remainingOwnedOld, [], 'next startup removes installer-owned .old-<pid> backups');
        assert.equal(existsSync(join(fx.prefix, 'update-aside-cleanup.json')), false, 'drained manifest is removed');
        assert.equal(existsSync(unrelatedOld), true, 'unrelated foo.old-123 must never be deleted');

        ctx.recorder.event('win-update-file-lock.replace', {
          recordedSteps: recordedSteps.map((row) => `${row.step}:${row.status}`),
          stopRequestedPids,
          remainingOwnedOld,
          unrelatedPreserved: existsSync(unrelatedOld),
          installedVersion: result.installedVersion,
        });
        return { ok: true };
      } finally {
        rmSync(fx.root, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'WIN-UPDATE-FILE-LOCK-EDGES',
    title: 'Stop timeout and PID reuse abort with 0 changes, installer rollback traces surface cleanly, locked .old-* and foo.old-123 are preserved',
    async run(ctx) {
      const ps1 = readFileSync(INSTALL_PS1_PATH, 'utf8');
      const policy = loadWinUpdateFileLockPolicy();

      // Edge 1: Stop verification timeout -> 0 files changed, installer never runs, old version stays intact.
      const timeoutFx = createInstallFixture();
      let timeoutResultReason = '';
      try {
        const fakeEnv = makeFakeEnv(timeoutFx);
        // ps1-encoding: not-ps1 timeout runtime JSON
        writeFileSync(timeoutFx.runtimeJson, JSON.stringify({ pid: 8822, startedAt: DAEMON_STARTED_AT }));
        let clockMs = 0;
        let installerRan = false;
        const stopRequested: number[] = [];

        const timeoutProbe = createWindowsStopProbe({
          prefix: timeoutFx.prefix,
          policy,
          runtimePaths: [timeoutFx.runtimeJson],
          expectedBunPaths: [timeoutFx.bunExe],
          isPidAlive: (pid) => pid === 8822,
          inspectProcess: () => ({ executablePath: timeoutFx.bunExe, startedAtMs: DAEMON_STARTED_AT_MS }),
          killPid: (pid) => { stopRequested.push(pid); },
          now: () => clockMs,
        });

        const timeoutResult = await runUpdateForInstallation(
          { version: '0.4.18' },
          {
            cliRoot: timeoutFx.cliRoot,
            release: {
              os: 'win32',
              releaseBase: 'https://example.invalid/releases',
              shell: { env: fakeEnv, existsSync: (p) => p === PWSH_EXE },
              out: { log() {}, error() {} },
              kickDocsIndex() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
              isReleaseRunActive: () => false,
              wait: async (ms: number) => { clockMs += ms; },
              fetchInstaller: async () => ps1,
              run: () => {
                installerRan = true;
                return { status: 0, stderr: '' };
              },
              windowsStop: timeoutProbe,
            },
          },
        );

        assert.equal(timeoutResult.exitCode, 1);
        assert.equal(installerRan, false, 'installer must not run when daemon stop verification times out');
        assert.deepEqual(stopRequested, [8822]);
        assert.equal(JSON.parse(readFileSync(timeoutFx.installJson, 'utf8')).version, '0.4.17');
        assert.equal(
          timeoutResult.reason,
          '정지 확인 시간 초과(daemon pid 8822, 15000ms): 변경 없음 — 옛 판 유지. 다음: eln nexus stop 실행 후 다시 시도',
        );
        timeoutResultReason = timeoutResult.reason;
      } finally {
        rmSync(timeoutFx.root, { recursive: true, force: true });
      }

      // Edge 2: PID reuse (alive PID with different image path) -> 0 kills, update aborted honestly.
      const reuseFx = createInstallFixture();
      let pidReuseReason = '';
      try {
        const fakeEnv = makeFakeEnv(reuseFx);
        // ps1-encoding: not-ps1 PID reuse runtime JSON
        writeFileSync(reuseFx.runtimeJson, JSON.stringify({ pid: 9933, startedAt: DAEMON_STARTED_AT }));
        let installerRan = false;
        const killed: number[] = [];

        const reuseProbe = createWindowsStopProbe({
          prefix: reuseFx.prefix,
          policy,
          runtimePaths: [reuseFx.runtimeJson],
          expectedBunPaths: [reuseFx.bunExe],
          isPidAlive: (pid) => pid === 9933,
          inspectProcess: () => ({ executablePath: 'C:\\Windows\\System32\\notepad.exe', startedAtMs: DAEMON_STARTED_AT_MS }),
          killPid: (pid) => { killed.push(pid); },
        });

        const reuseResult = await runUpdateForInstallation(
          { version: '0.4.18' },
          {
            cliRoot: reuseFx.cliRoot,
            release: {
              os: 'win32',
              releaseBase: 'https://example.invalid/releases',
              shell: { env: fakeEnv, existsSync: (p) => p === PWSH_EXE },
              out: { log() {}, error() {} },
              kickDocsIndex() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
              isReleaseRunActive: () => false,
              fetchInstaller: async () => ps1,
              run: () => {
                installerRan = true;
                return { status: 0, stderr: '' };
              },
              windowsStop: reuseProbe,
            },
          },
        );

        assert.equal(reuseResult.exitCode, 1);
        assert.deepEqual(killed, [], 'reused PID with non-matching image path must never be killed');
        assert.equal(installerRan, false, 'installer must not run when daemon identity is uncertain');
        assert.deepEqual(reuseResult.winFileLockSteps?.map((r) => `${r.step}:${r.status}`), ['stop-verify:failed']);
        assert.match(reuseResult.reason, /신원 불확실/);
        assert.match(reuseResult.reason, /종료하지 않고 갱신 중단/);
        assert.equal(JSON.parse(readFileSync(reuseFx.installJson, 'utf8')).version, '0.4.17');
        pidReuseReason = reuseResult.reason;
      } finally {
        rmSync(reuseFx.root, { recursive: true, force: true });
      }

      // Edge 3: Installer reports file-lock failure + rollback -> self-update records rollback & failed rows, keeps old version.
      const failFx = createInstallFixture();
      let installerFailReason = '';
      try {
        const fakeEnv = makeFakeEnv(failFx);
        const failResult = await runUpdateForInstallation(
          { version: '0.4.18' },
          {
            cliRoot: failFx.cliRoot,
            release: {
              os: 'win32',
              releaseBase: 'https://example.invalid/releases',
              shell: { env: fakeEnv, existsSync: (p) => p === PWSH_EXE },
              out: { log() {}, error() {} },
              kickDocsIndex() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
              isReleaseRunActive: () => false,
              fetchInstaller: async () => ps1,
              windowsStop: { probeState: () => ({ kind: 'stopped' }) },
              run: () => ({
                status: 1,
                stdout: `WIN-LOCK-STEP: rollback rolled-back ${failFx.prefix}`,
                stderr: `ERROR: file lock prevented updating ${failFx.elnShim} (EPERM). Next: stop running elanous processes (eln nexus stop) and retry.`,
              }),
            },
          },
        );

        assert.equal(failResult.exitCode, 1);
        assert.equal(failResult.installedVersion, null);
        assert.deepEqual(failResult.winFileLockSteps?.map((r) => `${r.step}:${r.status}`), [
          'stop-verify:ok',
          'rollback:rolled-back',
          'failed:failed',
        ]);
        assert.match(failResult.reason, /eln\.cmd/);
        assert.match(failResult.reason, /EPERM/);
        assert.match(failResult.reason, /eln nexus stop/);
        assert.equal(JSON.parse(readFileSync(failFx.installJson, 'utf8')).version, '0.4.17');
        installerFailReason = failResult.reason;
      } finally {
        rmSync(failFx.root, { recursive: true, force: true });
      }

      // Edge 4: Installer reports partial rollback (install.json locked during restore) -> self-update surfaces honest partial-rollback message.
      const partialFx = createInstallFixture();
      let partialRollbackReason = '';
      try {
        const fakeEnv = makeFakeEnv(partialFx);
        const partialResult = await runUpdateForInstallation(
          { version: '0.4.18' },
          {
            cliRoot: partialFx.cliRoot,
            release: {
              os: 'win32',
              releaseBase: 'https://example.invalid/releases',
              shell: { env: fakeEnv, existsSync: (p) => p === PWSH_EXE },
              out: { log() {}, error() {} },
              kickDocsIndex() {},
              listRailSafeProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
              isReleaseRunActive: () => false,
              fetchInstaller: async () => ps1,
              windowsStop: { probeState: () => ({ kind: 'stopped' }) },
              run: () => ({
                status: 1,
                stdout: `WIN-LOCK-STEP: rollback partial ${partialFx.installJson}`,
                stderr: `ERROR: failed to write prefix install.json (sharing violation)`,
              }),
            },
          },
        );

        assert.equal(partialResult.exitCode, 1);
        assert.equal(partialResult.installedVersion, null);
        assert.deepEqual(partialResult.winFileLockSteps?.map((r) => `${r.step}:${r.status}`), [
          'stop-verify:ok',
          'rollback:partial',
          'failed:failed',
        ]);
        assert.equal(partialResult.winFileLockSteps?.[1]?.target, partialFx.installJson);
        assert.match(partialResult.reason, /install\.json 복원 중 잠금/);
        assert.equal(partialResult.reason.includes(partialFx.installJson), true);
        partialRollbackReason = partialResult.reason;
      } finally {
        rmSync(partialFx.root, { recursive: true, force: true });
      }

      // Edge 5: Locked .old-* file on next startup -> skipped silently (0 errors), unlocked .old-* removed, foo.old-123 preserved.
      const cleanupFx = createInstallFixture();
      try {
        const lockedOld = join(cleanupFx.bunDir, 'bun.exe.old-9001');
        const freeOld = join(cleanupFx.binDir, 'elanous.cmd.old-9002');
        const unrelatedOld = join(cleanupFx.binDir, 'foo.old-123');
        // ps1-encoding: not-ps1 locked cleanup fixture
        writeFileSync(lockedOld, 'still-in-use');
        // ps1-encoding: not-ps1 unlocked cleanup fixture
        writeFileSync(freeOld, 'free-to-delete');
        // ps1-encoding: not-ps1 unrelated cleanup fixture
        writeFileSync(unrelatedOld, 'user-unrelated');

        const fakeEnv = makeFakeEnv(cleanupFx);
        const stderrLines: string[] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => { stderrLines.push(args.map(String).join(' ')); };
        try {
          prependElanousBinToPath(fakeEnv, {
            home: cleanupFx.root,
            scriptPath: join(cleanupFx.oldVersionDir, 'node_modules', 'elanous', 'bin', 'elanous.mjs'),
            platform: 'win32',
            execPath: cleanupFx.bunExe,
            unlink: (target: string) => {
              if (target === lockedOld) {
                const err = new Error(`EBUSY: resource busy or locked, unlink '${target}'`) as NodeJS.ErrnoException;
                err.code = 'EBUSY';
                throw err;
              }
              unlinkSync(target);
            },
          });
        } finally {
          console.error = originalError;
        }

        assert.deepEqual(stderrLines, [], 'locked .old-* cleanup must produce 0 error lines');
        assert.equal(existsSync(lockedOld), true, 'locked .old-* stays until unlocked');
        assert.equal(existsSync(freeOld), false, 'unlocked owned .old-* is removed');
        assert.equal(existsSync(unrelatedOld), true, 'unrelated foo.old-123 must stay untouched');

        ctx.recorder.event('win-update-file-lock.edges', {
          timeoutResultReason,
          pidReuseReason,
          installerFailReason,
          partialRollbackReason,
          lockedOldStillPresent: existsSync(lockedOld),
          freeOldRemoved: !existsSync(freeOld),
          unrelatedPreserved: existsSync(unrelatedOld),
          stderrErrorCount: stderrLines.length,
        });
        return { ok: true };
      } finally {
        rmSync(cleanupFx.root, { recursive: true, force: true });
      }
    },
  },
];
