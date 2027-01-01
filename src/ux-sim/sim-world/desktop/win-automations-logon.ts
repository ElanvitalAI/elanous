// WIN-AUTOMATIONS-LOGON — real Windows logon-resident daemon install/status/uninstall + platform dispatch on win32/darwin/linux seams:
//   WIN-AUTOMATIONS-LOGON        install → literal schtasks /Create /SC ONLOGON /RL LIMITED /F once (shim-resolved bun+entry)
//                                → status = installed → second install refreshes with /F (0 duplicates) + resident ledger row
//   WIN-AUTOMATIONS-LOGON-EDGES  uninstall → literal schtasks /Delete once · schtasks rc!=0 → honest one-line error
//                                · darwin/linux seams keep launchd and systemd paths unchanged
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { RunCli } from '../../../nexus/config/secrets/cli-helper.js';
import { installResidentDaemon, statusResidentDaemon, uninstallResidentDaemon } from '../../../nexus/install/index.js';
import { installWindowsLogonTask, uninstallWindowsLogonTask } from '../../../nexus/install/windows-logon.js';
import type { SimWorldScenario } from '../types.js';

const LOCAL_APP_DATA = 'C:\\Users\\student\\AppData\\Local';
const SHIM_PATH = 'C:\\Users\\student\\AppData\\Local\\elanous\\bin\\elanous.cmd';
const SHIM_TEXT = [
  '@echo off',
  'rem elanous-wrapper',
  '"C:\\Users\\student\\AppData\\Local\\elanous\\bun\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*',
  '',
].join('\r\n');
const EXPECTED_TASK_NAME = 'ElanousNexus';
const EXPECTED_TASK_RUN = '"C:\\Users\\student\\AppData\\Local\\elanous\\bun\\bun.exe" "C:\\Users\\student\\AppData\\Local\\elanous\\current\\node_modules\\elanous\\bin\\elanous.mjs" nexus run';
const EXPECTED_CREATE_ARGV = [
  'schtasks',
  '/Create',
  '/SC',
  'ONLOGON',
  '/TN',
  EXPECTED_TASK_NAME,
  '/TR',
  EXPECTED_TASK_RUN,
  '/RL',
  'LIMITED',
  '/F',
];
const EXPECTED_DELETE_ARGV = ['schtasks', '/Delete', '/TN', EXPECTED_TASK_NAME, '/F'];

// OS-boundary double for schtasks.exe only; all policy parsing, shim parsing, argv building, and ledger registration are real.
function createSchtasksBoundary() {
  const calls: string[][] = [];
  const tasks = new Map<string, { trigger: string; runLevel: string; taskRun: string; status: string }>();

  const runCli: RunCli = async (cmd) => {
    calls.push([...cmd]);
    if (cmd[0] !== 'schtasks') {
      return { exitCode: 127, stdout: '', stderr: `unexpected executable: ${cmd[0]}` };
    }
    const verb = cmd[1];
    const tnIdx = cmd.indexOf('/TN');
    const name = tnIdx >= 0 ? (cmd[tnIdx + 1] ?? '') : '';
    if (verb === '/Create') {
      const scIdx = cmd.indexOf('/SC');
      const trIdx = cmd.indexOf('/TR');
      const rlIdx = cmd.indexOf('/RL');
      const force = cmd.includes('/F');
      if (tasks.has(name) && !force) {
        return { exitCode: 1, stdout: '', stderr: `ERROR: Task "${name}" already exists.` };
      }
      tasks.set(name, {
        trigger: scIdx >= 0 ? (cmd[scIdx + 1] ?? '') : '',
        taskRun: trIdx >= 0 ? (cmd[trIdx + 1] ?? '') : '',
        runLevel: rlIdx >= 0 ? (cmd[rlIdx + 1] ?? '') : '',
        status: 'Ready',
      });
      return { exitCode: 0, stdout: `SUCCESS: The scheduled task "${name}" has successfully been created.\r\n`, stderr: '' };
    }
    if (verb === '/Query') {
      const task = tasks.get(name);
      if (!task) {
        return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.\r\n' };
      }
      return {
        exitCode: 0,
        stdout: [
          'HostName:                             WIN-SIM-BOX',
          `TaskName:                             \\${name}`,
          `Status:                               ${task.status}`,
          `Task To Run:                          ${task.taskRun}`,
          '',
        ].join('\r\n'),
        stderr: '',
      };
    }
    if (verb === '/Delete') {
      if (!tasks.has(name)) {
        return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.\r\n' };
      }
      tasks.delete(name);
      return { exitCode: 0, stdout: `SUCCESS: The scheduled task "${name}" was successfully deleted.\r\n`, stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: `unsupported schtasks verb: ${verb}` };
  };

  return { calls, tasks, runCli };
}

function readSyntheticShim(path: string): string {
  if (path === SHIM_PATH) return SHIM_TEXT;
  throw new Error(`ENOENT: ${path}`);
}

function createTempLedgerDir(): string {
  const base = isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
  return mkdtempSync(join(base, 'win-automations-logon-sim-'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-AUTOMATIONS-LOGON',
    title: 'Windows logon task installs user-scope ONLOGON/LIMITED once, reports installed, refreshes idempotently, and logs a ledger row',
    async run(ctx) {
      const schtasks = createSchtasksBoundary();
      const ledgerDir = createTempLedgerDir();
      const ledgerPath = join(ledgerDir, 'events.jsonl');
      try {
        const first = await installResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: {
            localAppData: LOCAL_APP_DATA,
            readFile: readSyntheticShim,
            runCli: schtasks.runCli,
            host: 'win-sim-box',
          },
        });
        assert.equal(first.backend, 'windows-logon');
        assert.equal(first.result.outcome, 'installed');
        assert.equal(first.result.taskName, EXPECTED_TASK_NAME);
        assert.equal(first.result.registeredInLedger, true);
        assert.deepEqual(schtasks.calls, [EXPECTED_CREATE_ARGV]);
        assert.equal(schtasks.tasks.size, 1);

        const status = await statusResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: { runCli: schtasks.runCli },
        });
        assert.equal(status.backend, 'windows-logon');
        assert.equal(status.result.outcome, 'installed');
        assert.equal(status.result.taskName, EXPECTED_TASK_NAME);

        // Re-install must refresh in place via /F with zero duplicate tasks.
        const second = await installResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: {
            localAppData: LOCAL_APP_DATA,
            readFile: readSyntheticShim,
            runCli: schtasks.runCli,
            host: 'win-sim-box',
          },
        });
        assert.equal(second.backend, 'windows-logon');
        assert.equal(second.result.outcome, 'installed');
        assert.equal(schtasks.tasks.size, 1);
        const createCalls = schtasks.calls.filter((c) => c[1] === '/Create');
        assert.equal(createCalls.length, 2);
        assert.deepEqual(createCalls[1], EXPECTED_CREATE_ARGV);

        // Verify the test-universe ledger recorded the resident actor row (U1).
        const rows = readFileSync(ledgerPath, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { event: string; actor?: { id?: string; registered?: boolean; wake?: string; meta?: Record<string, unknown> } });
        assert.ok(rows.length >= 1, 'resident ledger row must be written');
        const residentRow = rows[0]!;
        assert.equal(residentRow.event, 'world-actor');
        assert.equal(residentRow.actor?.id, 'win-logon:ElanousNexus@win-sim-box');
        assert.equal(residentRow.actor?.registered, true);
        assert.equal(residentRow.actor?.wake, 'onlogon (resident)');
        assert.equal(residentRow.actor?.meta?.trigger, 'ONLOGON');
        assert.equal(residentRow.actor?.meta?.runLevel, 'LIMITED');
        assert.equal(residentRow.actor?.meta?.taskName, EXPECTED_TASK_NAME);

        ctx.recorder.event('windows.logon.installed', {
          taskName: EXPECTED_TASK_NAME,
          trigger: 'ONLOGON',
          runLevel: 'LIMITED',
          createCalls: createCalls.length,
          registeredTasks: schtasks.tasks.size,
          ledgerRows: rows.length,
        });
        return { ok: true };
      } finally {
        rmSync(ledgerDir, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'WIN-AUTOMATIONS-LOGON-EDGES',
    title: 'Uninstall deletes once, schtasks rc!=0 returns honest one-line error, and darwin/linux seams keep launchd/systemd intact',
    async run(ctx) {
      const schtasks = createSchtasksBoundary();
      const ledgerDir = createTempLedgerDir();
      const ledgerPath = join(ledgerDir, 'events.jsonl');
      try {
        const installed = await installResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: {
            localAppData: LOCAL_APP_DATA,
            readFile: readSyntheticShim,
            runCli: schtasks.runCli,
            host: 'win-sim-box',
          },
        });
        assert.equal(installed.backend, 'windows-logon');
        assert.equal(installed.result.outcome, 'installed');
        assert.equal(installed.result.registeredInLedger, true);

        const uninstalled = await uninstallResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: { runCli: schtasks.runCli },
        });
        assert.equal(uninstalled.backend, 'windows-logon');
        assert.deepEqual(uninstalled.result, { outcome: 'uninstalled', taskName: EXPECTED_TASK_NAME, removed: true });
        const deleteCalls = schtasks.calls.filter((c) => c[1] === '/Delete');
        assert.deepEqual(deleteCalls, [EXPECTED_DELETE_ARGV]);
        assert.equal(schtasks.tasks.size, 0);

        const afterDelete = await statusResidentDaemon({
          platformOverride: 'win32',
          ledgerPath,
          windowsLogon: { runCli: schtasks.runCli },
        });
        assert.equal(afterDelete.backend, 'windows-logon');
        assert.deepEqual(afterDelete.result, { outcome: 'not-installed', taskName: EXPECTED_TASK_NAME });

        // schtasks non-zero exit → honest single-line error with exit code and stderr.
        const failingSchtasks: RunCli = async () => ({
          exitCode: 5,
          stdout: '',
          stderr: 'ERROR: Access is denied.\r\nUser policy denied task write.\r\n',
        });
        const failedInstall = await installWindowsLogonTask({
          platformOverride: 'win32',
          localAppData: LOCAL_APP_DATA,
          readFile: readSyntheticShim,
          runCli: failingSchtasks,
          ledgerPath,
          host: 'win-sim-box',
        });
        assert.equal(failedInstall.outcome, 'error');
        assert.equal(failedInstall.exitCode, 5);
        assert.ok(failedInstall.reason.includes('exit 5') && failedInstall.reason.includes('Access is denied.'));
        assert.ok(!/[\r\n]/.test(failedInstall.reason), 'error reason must be one line');

        const failedDelete = await uninstallWindowsLogonTask({
          platformOverride: 'win32',
          runCli: failingSchtasks,
          ledgerPath,
        });
        assert.equal(failedDelete.outcome, 'error');
        assert.equal(failedDelete.exitCode, 5);
        assert.ok(!/[\r\n]/.test(failedDelete.reason), 'delete error reason must be one line');

        // macOS darwin seam → launchd path unchanged.
        const darwinCalls: string[][] = [];
        let wrotePlist = '';
        const darwinInstall = await installResidentDaemon({
          platformOverride: 'darwin',
          launchd: {
            uid: 501,
            noStart: true,
            env: { PATH: '/usr/bin' },
            associatedBundleIds: [],
            writePlist: (p) => { wrotePlist = p; },
            runCli: async (cmd) => { darwinCalls.push([...cmd]); return { exitCode: 1, stdout: '', stderr: 'Service not found' }; },
          },
        });
        assert.equal(darwinInstall.backend, 'launchd');
        assert.equal(darwinInstall.result.outcome, 'installed');
        assert.ok(wrotePlist.endsWith('com.elanous.nexus.plist'));
        // Installation inspects the loaded service before writing, even with noStart.
        assert.deepEqual(darwinCalls, [['launchctl', 'print', 'gui/501/com.elanous.nexus']]);
        const darwinStatus = await statusResidentDaemon({
          platformOverride: 'darwin',
          launchd: {
            uid: 501,
            runCli: async (cmd) => {
              darwinCalls.push([...cmd]);
              return { exitCode: 0, stdout: 'state = running\npid = 9001\n', stderr: '' };
            },
          },
        });
        assert.equal(darwinStatus.backend, 'launchd');
        assert.equal(darwinStatus.result.outcome, 'running');
        assert.deepEqual(darwinCalls, [
          ['launchctl', 'print', 'gui/501/com.elanous.nexus'], // install ownership inspection
          ['launchctl', 'print', 'gui/501/com.elanous.nexus'], // status
        ]);

        // Linux seam → systemd --user path unchanged.
        const linuxCalls: string[][] = [];
        let wroteUnit = '';
        const linuxInstall = await installResidentDaemon({
          platformOverride: 'linux',
          systemd: {
            noStart: true,
            env: { PATH: '/usr/bin' },
            ensureDir: () => undefined,
            writeUnit: (p) => { wroteUnit = p; },
            runCli: async (cmd) => { linuxCalls.push([...cmd]); return { exitCode: 0, stdout: '', stderr: '' }; },
          },
        });
        assert.equal(linuxInstall.backend, 'systemd');
        assert.equal(linuxInstall.result.outcome, 'installed');
        assert.ok(wroteUnit.endsWith('elanous-nexus.service'));
        const linuxStatus = await statusResidentDaemon({
          platformOverride: 'linux',
          systemd: {
            unitDir: '/nonexistent-unit-dir',
            runCli: async (cmd) => {
              linuxCalls.push([...cmd]);
              if (cmd[2] === 'is-active') return { exitCode: 0, stdout: 'active\n', stderr: '' };
              return { exitCode: 0, stdout: 'enabled\n', stderr: '' };
            },
          },
        });
        assert.equal(linuxStatus.backend, 'systemd');
        assert.equal(linuxStatus.result.outcome, 'running');
        assert.deepEqual(linuxCalls, [
          ['systemctl', '--user', 'daemon-reload'],
          ['systemctl', '--user', 'is-active', 'elanous-nexus.service'],
          ['systemctl', '--user', 'is-enabled', 'elanous-nexus.service'],
        ]);

        ctx.recorder.event('windows.logon.edges', {
          deleteCalls: deleteCalls.length,
          errorExitCode: failedInstall.exitCode,
          darwinBackend: darwinInstall.backend,
          linuxBackend: linuxInstall.backend,
        });
        return { ok: true };
      } finally {
        rmSync(ledgerDir, { recursive: true, force: true });
      }
    },
  },
];
