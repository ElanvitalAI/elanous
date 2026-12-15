import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { prodInstanceRoot } from '../../instance/resolve.js';
import { isInsideOpsRoot } from '../../instance/test-write-guard.js';
import { resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import type { RunCli } from '../config/secrets/cli-helper.js';
import {
  formatTaskRunCommand,
  installWindowsLogonTask,
  loadDaemonResidentPolicy,
  parseDaemonResidentPolicy,
  resolveWindowsDaemonCommand,
  statusWindowsLogonTask,
  uninstallWindowsLogonTask,
} from './windows-logon.js';
import { installResidentDaemon, selectResidentBackend, statusResidentDaemon, uninstallResidentDaemon } from './index.js';

const LOCAL_APP_DATA = 'C:\\Users\\kim\\AppData\\Local';
const SHIM_PATH = 'C:\\Users\\kim\\AppData\\Local\\elanous\\bin\\elanous.cmd';
const SHIM_TEXT = [
  '@echo off',
  'rem elanous-wrapper',
  '"C:\\Users\\kim\\AppData\\Local\\elanous\\bun\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*',
  '',
].join('\r\n');
const EXPECTED_BUN = 'C:\\Users\\kim\\AppData\\Local\\elanous\\bun\\bun.exe';
const EXPECTED_ENTRY = 'C:\\Users\\kim\\AppData\\Local\\elanous\\current\\node_modules\\elanous\\bin\\elanous.mjs';
const EXPECTED_TR = `"${EXPECTED_BUN}" "${EXPECTED_ENTRY}" nexus run`;

function makeSchtasksStub(initialInstalled = false) {
  const calls: string[][] = [];
  let installed = initialInstalled;
  let storedTaskRun = initialInstalled ? EXPECTED_TR : '';
  const runCli: RunCli = async (cmd) => {
    calls.push([...cmd]);
    if (cmd[0] !== 'schtasks') {
      return { exitCode: 127, stdout: '', stderr: `unexpected tool: ${cmd[0]}` };
    }
    if (cmd[1] === '/Create') {
      installed = true;
      const trIdx = cmd.indexOf('/TR');
      storedTaskRun = trIdx >= 0 ? (cmd[trIdx + 1] ?? '') : '';
      return { exitCode: 0, stdout: 'SUCCESS: The scheduled task "ElanousNexus" has successfully been created.\r\n', stderr: '' };
    }
    if (cmd[1] === '/Query') {
      if (!installed) {
        return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.\r\n' };
      }
      return {
        exitCode: 0,
        stdout: [
          'HostName:                             WIN-BOX',
          'TaskName:                             \\ElanousNexus',
          'Status:                               Ready',
          `Task To Run:                          ${storedTaskRun}`,
          '',
        ].join('\r\n'),
        stderr: '',
      };
    }
    if (cmd[1] === '/Delete') {
      if (!installed) {
        return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.\r\n' };
      }
      installed = false;
      storedTaskRun = '';
      return { exitCode: 0, stdout: 'SUCCESS: The scheduled task "ElanousNexus" was successfully deleted.\r\n', stderr: '' };
    }
    return { exitCode: 1, stdout: '', stderr: `unsupported schtasks verb: ${cmd[1]}` };
  };
  return { calls, runCli, isInstalled: () => installed };
}

describe('daemon-resident policy', () => {
  test('loads graphs/policies/daemon-resident.yaml with expected user-scope logon defaults', () => {
    const policy = loadDaemonResidentPolicy();
    expect(policy.taskName).toBe('ElanousNexus');
    expect(policy.trigger).toBe('ONLOGON');
    expect(policy.runLevel).toBe('LIMITED');
    expect(policy.restartIntervalSeconds).toBe(10);
    expect(policy.schtasksTimeoutMs).toBe(10_000);
    expect(policy.installPrefix).toBe('elanous');
    expect(policy.shim).toBe('bin\\elanous.cmd');
    expect(policy.daemonArgs).toEqual(['nexus', 'run']);
  });

  test('rejects elevated run_level (HIGHEST) and malformed policy documents', () => {
    expect(() => parseDaemonResidentPolicy(null)).toThrow();
    expect(() => parseDaemonResidentPolicy({
      version: 1,
      daemon_resident: {
        version: 1,
        windows_logon: {
          task_name: 'ElanousNexus',
          trigger: 'ONLOGON',
          run_level: 'HIGHEST',
          restart_interval_seconds: 10,
          schtasks_timeout_ms: 10_000,
          install_prefix: 'elanous',
          shim: 'bin\\elanous.cmd',
          daemon_args: ['nexus', 'run'],
          world_actor_purpose: 'nexus daemon',
          world_actor_owner: 'TC',
          world_actor_wake: 'onlogon (resident)',
        },
      },
    })).toThrow(/LIMITED/);
  });

  test('clamps numeric policy bounds safely', () => {
    const clamped = parseDaemonResidentPolicy({
      version: 1,
      daemon_resident: {
        version: 1,
        windows_logon: {
          task_name: 'ElanousNexus',
          trigger: 'ONLOGON',
          run_level: 'LIMITED',
          restart_interval_seconds: 99_999,
          schtasks_timeout_ms: 50,
          install_prefix: 'elanous',
          shim: 'bin\\elanous.cmd',
          daemon_args: ['nexus', 'run'],
          world_actor_purpose: 'nexus daemon',
          world_actor_owner: 'TC',
          world_actor_wake: 'onlogon (resident)',
        },
      },
    });
    expect(clamped.restartIntervalSeconds).toBe(3600);
    expect(clamped.schtasksTimeoutMs).toBe(1000);
  });
});

describe('resolveWindowsDaemonCommand & formatTaskRunCommand', () => {
  test('reuses first-run-win-native parseShim to resolve bun.exe and entry without path literals', () => {
    const cmd = resolveWindowsDaemonCommand({
      localAppData: LOCAL_APP_DATA,
      readFile: (path) => {
        if (path === SHIM_PATH) return SHIM_TEXT;
        throw new Error(`ENOENT: ${path}`);
      },
    });
    expect(cmd).toEqual([EXPECTED_BUN, EXPECTED_ENTRY, 'nexus', 'run']);
    expect(formatTaskRunCommand(cmd)).toBe(EXPECTED_TR);
  });

  test('preserves paths containing spaces when formatting /TR', () => {
    const cmd = [
      'C:\\Users\\Kim Minsoo\\AppData\\Local\\elanous\\bun\\bun.exe',
      'C:\\Users\\Kim Minsoo\\AppData\\Local\\elanous\\current\\node_modules\\elanous\\bin\\elanous.mjs',
      'nexus',
      'run',
    ];
    expect(formatTaskRunCommand(cmd)).toBe(
      '"C:\\Users\\Kim Minsoo\\AppData\\Local\\elanous\\bun\\bun.exe" "C:\\Users\\Kim Minsoo\\AppData\\Local\\elanous\\current\\node_modules\\elanous\\bin\\elanous.mjs" nexus run',
    );
  });
});

function safeTmpBase(): string {
  return isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
}

async function withTempLedger<T>(fn: (ledgerPath: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(safeTmpBase(), 'win-logon-test-'));
  try {
    return await fn(join(dir, 'events.jsonl'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('installWindowsLogonTask / statusWindowsLogonTask / uninstallWindowsLogonTask', () => {
  test('installs user-scope ONLOGON LIMITED task, reports status=installed, updates idempotently with /F, and records ledger row', async () => {
    const stub = makeSchtasksStub(false);
    await withTempLedger(async (ledgerPath) => {
      const readFile = (p: string) => {
        if (p === SHIM_PATH) return SHIM_TEXT;
        throw new Error(`ENOENT: ${p}`);
      };
      const first = await installWindowsLogonTask({
        platformOverride: 'win32',
        localAppData: LOCAL_APP_DATA,
        readFile,
        runCli: stub.runCli,
        ledgerPath,
        host: 'win-test-box',
      });
      expect(first.outcome).toBe('installed');
      if (first.outcome === 'installed') {
        expect(first.taskName).toBe('ElanousNexus');
        expect(first.registeredInLedger).toBe(true);
      }
      expect(stub.calls).toEqual([
        ['schtasks', '/Create', '/SC', 'ONLOGON', '/TN', 'ElanousNexus', '/TR', EXPECTED_TR, '/RL', 'LIMITED', '/F'],
      ]);

      const status = await statusWindowsLogonTask({
        platformOverride: 'win32',
        runCli: stub.runCli,
        ledgerPath,
      });
      expect(status.outcome).toBe('installed');
      if (status.outcome === 'installed') {
        expect(status.taskName).toBe('ElanousNexus');
        expect(status.running).toBe(false);
      }

      const second = await installWindowsLogonTask({
        platformOverride: 'win32',
        localAppData: LOCAL_APP_DATA,
        readFile,
        runCli: stub.runCli,
        ledgerPath,
        host: 'win-test-box',
      });
      expect(second.outcome).toBe('installed');
      // Only 2 /Create calls total (each with /F overwrite, 0 duplicates) + 1 /Query call
      const createCalls = stub.calls.filter((c) => c[1] === '/Create');
      expect(createCalls.length).toBe(2);
      expect(createCalls[1]).toEqual([
        'schtasks', '/Create', '/SC', 'ONLOGON', '/TN', 'ElanousNexus', '/TR', EXPECTED_TR, '/RL', 'LIMITED', '/F',
      ]);

      const ledgerLines = readFileSync(ledgerPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(ledgerLines.length).toBeGreaterThanOrEqual(1);
      expect(ledgerLines[0].event).toBe('world-actor');
      expect(ledgerLines[0].actor.id).toBe('win-logon:ElanousNexus@win-test-box');
      expect(ledgerLines[0].actor.registered).toBe(true);
      expect(ledgerLines[0].actor.meta.trigger).toBe('ONLOGON');
      expect(ledgerLines[0].actor.meta.runLevel).toBe('LIMITED');
    });
  });

  test('uninstalls with a single /Delete call and surfaces honest one-line error on schtasks rc!=0', async () => {
    const stub = makeSchtasksStub(true);
    await withTempLedger(async (ledgerPath) => {
      const removed = await uninstallWindowsLogonTask({
        platformOverride: 'win32',
        runCli: stub.runCli,
        ledgerPath,
      });
      expect(removed).toEqual({ outcome: 'uninstalled', taskName: 'ElanousNexus', removed: true });
      expect(stub.calls).toEqual([
        ['schtasks', '/Delete', '/TN', 'ElanousNexus', '/F'],
      ]);

      const failingCli: RunCli = async () => ({
        exitCode: 5,
        stdout: '',
        stderr: 'ERROR: Access is denied.\r\nPlease check permissions.\r\n',
      });
      const failedCreate = await installWindowsLogonTask({
        platformOverride: 'win32',
        localAppData: LOCAL_APP_DATA,
        readFile: () => SHIM_TEXT,
        runCli: failingCli,
        ledgerPath,
        host: 'win-test-box',
      });
      expect(failedCreate.outcome).toBe('error');
      if (failedCreate.outcome === 'error') {
        expect(failedCreate.exitCode).toBe(5);
        expect(failedCreate.reason).toContain('exit 5');
        expect(failedCreate.reason).toContain('Access is denied.');
        expect(failedCreate.reason).not.toMatch(/[\r\n]/);
      }

      const failedDelete = await uninstallWindowsLogonTask({
        platformOverride: 'win32',
        runCli: failingCli,
        ledgerPath,
      });
      expect(failedDelete.outcome).toBe('error');
      if (failedDelete.outcome === 'error') {
        expect(failedDelete.exitCode).toBe(5);
        expect(failedDelete.reason).not.toMatch(/[\r\n]/);
      }
    });
  });

  test('returns not-supported on non-win32 platforms', async () => {
    await withTempLedger(async (ledgerPath) => {
      const res = await installWindowsLogonTask({ platformOverride: 'darwin', ledgerPath });
      expect(res.outcome).toBe('not-supported');
      const st = await statusWindowsLogonTask({ platformOverride: 'linux', ledgerPath });
      expect(st.outcome).toBe('not-supported');
      const un = await uninstallWindowsLogonTask({ platformOverride: 'darwin', ledgerPath });
      expect(un.outcome).toBe('not-supported');
    });
  });
});

describe('platform dispatcher (src/nexus/install/index.ts)', () => {
  test('selects launchd on darwin, systemd on linux, windows-logon on win32', () => {
    expect(selectResidentBackend('darwin')).toBe('launchd');
    expect(selectResidentBackend('linux')).toBe('systemd');
    expect(selectResidentBackend('win32')).toBe('windows-logon');
    expect(selectResidentBackend('freebsd')).toBe('unsupported');
  });

  test('windowsLogon.ledgerPath overrides the top-level ledgerPath for Windows dispatch', async () => {
    await withTempLedger(async ledgerPath => {
      const nested = ledgerPath + '.windows';
      const result = await installResidentDaemon({ platformOverride: 'win32', ledgerPath,
        windowsLogon: { ledgerPath: nested, localAppData: LOCAL_APP_DATA, readFile: () => SHIM_TEXT,
          runCli: makeSchtasksStub().runCli } });
      expect(result.result.outcome).toBe('installed');
      expect(existsSync(nested)).toBe(true);
      expect(existsSync(ledgerPath)).toBe(false);
    });
  });

  test('dispatches win32 to windows-logon while keeping darwin/linux launchd/systemd paths intact', async () => {
    const stub = makeSchtasksStub(false);
    await withTempLedger(async (ledgerPath) => {
      const winRes = await installResidentDaemon({
        platformOverride: 'win32',
        ledgerPath,
        windowsLogon: {
          localAppData: LOCAL_APP_DATA,
          readFile: () => SHIM_TEXT,
          runCli: stub.runCli,
          host: 'win-dispatch-box',
        },
      });
      expect(winRes.backend).toBe('windows-logon');
      expect(winRes.result.outcome).toBe('installed');
      if (winRes.backend === 'windows-logon' && winRes.result.outcome === 'installed') {
        expect(winRes.result.registeredInLedger).toBe(true);
      }

      const darwinCalls: string[][] = [];
      const darwinStatus = await statusResidentDaemon({
        platformOverride: 'darwin',
        launchd: {
          uid: 501,
          runCli: async (cmd) => {
            darwinCalls.push([...cmd]);
            return { exitCode: 0, stdout: 'state = running\npid = 4242\n', stderr: '' };
          },
        },
      });
      expect(darwinStatus.backend).toBe('launchd');
      expect(darwinStatus.result.outcome).toBe('running');
      expect(darwinCalls).toEqual([['launchctl', 'print', 'gui/501/com.elanous.nexus']]);

      const linuxCalls: string[][] = [];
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
      expect(linuxStatus.backend).toBe('systemd');
      expect(linuxStatus.result.outcome).toBe('running');
      expect(linuxCalls).toEqual([
        ['systemctl', '--user', 'is-active', 'elanous-nexus.service'],
        ['systemctl', '--user', 'is-enabled', 'elanous-nexus.service'],
      ]);

      const winUn = await uninstallResidentDaemon({
        platformOverride: 'win32',
        ledgerPath,
        windowsLogon: { runCli: stub.runCli },
      });
      expect(winUn.backend).toBe('windows-logon');
      expect(winUn.result.outcome).toBe('uninstalled');
    });
  });

  test('never creates or modifies the operating ledger under an isolated HOME', () => {
    const tmpBase = isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
    const fakeHome = mkdtempSync(join(tmpBase, 'win-logon-isolated-home-'));
    const explicitDir = mkdtempSync(join(tmpBase, 'win-logon-explicit-ledger-'));
    const explicitLedger = join(explicitDir, 'events.jsonl');
    const operatingLedger = resourceLedgerPath(prodInstanceRoot(fakeHome));

    // Strip test-guard signals so the child behaves like a real non-test process whose HOME is fakeHome.
    const childEnv: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: fakeHome,
      TMPDIR: tmpBase,
    };

    const runProbe = (explicitPath: string) => {
      const probe = `
        import { installResidentDaemon, statusResidentDaemon, uninstallResidentDaemon } from './src/nexus/install/index.ts';
        import { installWindowsLogonTask, statusWindowsLogonTask, uninstallWindowsLogonTask } from './src/nexus/install/windows-logon.ts';
        import { resourceLedgerPath } from './src/resource-ledger/resource-ledger.ts';
        import { simWorldScenarios } from './src/ux-sim/sim-world/desktop/win-automations-logon.ts';

        const shimPath = ${JSON.stringify(SHIM_PATH)};
        const shimText = ${JSON.stringify(SHIM_TEXT)};
        const readFile = (p) => { if (p === shimPath) return shimText; throw new Error('ENOENT: ' + p); };
        let installed = false;
        const runCli = async (cmd) => {
          if (cmd[1] === '/Create') { installed = true; return { exitCode: 0, stdout: 'SUCCESS', stderr: '' }; }
          if (cmd[1] === '/Query') {
            if (!installed) return { exitCode: 1, stdout: '', stderr: 'ERROR: The system cannot find the file specified.' };
            return { exitCode: 0, stdout: 'TaskName: \\\\ElanousNexus\\r\\nStatus: Ready\\r\\n', stderr: '' };
          }
          if (cmd[1] === '/Delete') { installed = false; return { exitCode: 0, stdout: 'SUCCESS', stderr: '' }; }
          return { exitCode: 1, stdout: '', stderr: 'unsupported' };
        };

        const defaultLedger = resourceLedgerPath();
        const withoutLedger = await installWindowsLogonTask({
          platformOverride: 'win32',
          localAppData: ${JSON.stringify(LOCAL_APP_DATA)},
          readFile,
          runCli,
          host: 'win-iso-box',
        });
        const dispatchedWithoutLedger = await installResidentDaemon({
          platformOverride: 'win32',
          windowsLogon: {
            localAppData: ${JSON.stringify(LOCAL_APP_DATA)},
            readFile,
            runCli,
            host: 'win-iso-box',
          },
        });
        await statusWindowsLogonTask({ platformOverride: 'win32', runCli });
        await uninstallWindowsLogonTask({ platformOverride: 'win32', runCli });

        const explicitPath = ${JSON.stringify(explicitPath)};
        let withExplicit = null;
        if (explicitPath) {
          withExplicit = await installWindowsLogonTask({
            platformOverride: 'win32',
            localAppData: ${JSON.stringify(LOCAL_APP_DATA)},
            readFile,
            runCli,
            ledgerPath: explicitPath,
            host: 'win-iso-box',
          });
          await statusResidentDaemon({ platformOverride: 'win32', ledgerPath: explicitPath, windowsLogon: { runCli } });
          await uninstallResidentDaemon({ platformOverride: 'win32', ledgerPath: explicitPath, windowsLogon: { runCli } });
        }

        const recorder = { event() {} };
        for (const scenario of simWorldScenarios) {
          const res = await scenario.run({
            world: 'desktop',
            scenarioId: scenario.id,
            engine: 'legacy',
            seed: 1,
            universeRoot: '',
            random: () => 0,
            device: () => { throw new Error('no device'); },
            recorder,
          });
          if (!res.ok) throw new Error('scenario failed: ' + scenario.id);
        }

        console.log(JSON.stringify({
          defaultLedger,
          withoutLedgerRegistered: withoutLedger.outcome === 'installed' ? withoutLedger.registeredInLedger : null,
          dispatchedRegistered: dispatchedWithoutLedger.backend === 'windows-logon' && dispatchedWithoutLedger.result.outcome === 'installed'
            ? dispatchedWithoutLedger.result.registeredInLedger
            : null,
          explicitRegistered: withExplicit && withExplicit.outcome === 'installed' ? withExplicit.registeredInLedger : null,
        }));
      `;
      return spawnSync(process.execPath, ['-e', probe], {
        cwd: process.cwd(),
        env: childEnv,
        encoding: 'utf8',
        timeout: 30_000,
      });
    };

    try {
      // Phase 1: operating ledger absent — neither omitted ledgerPath nor sim scenarios may create it.
      expect(existsSync(operatingLedger)).toBe(false);
      const p1 = runProbe('');
      expect(p1.status).toBe(0);
      const out1 = JSON.parse(p1.stdout.trim().split('\n').at(-1)!) as {
        defaultLedger: string;
        withoutLedgerRegistered: boolean | null;
        dispatchedRegistered: boolean | null;
      };
      expect(out1.defaultLedger).toBe(operatingLedger);
      expect(existsSync(operatingLedger)).toBe(false);
      expect(out1.withoutLedgerRegistered).toBe(false);
      expect(out1.dispatchedRegistered).toBe(false);

      // Phase 2: operating ledger pre-exists — neither omitted nor explicit temp ledgerPath may modify it.
      const sentinel = '{"sentinel":"operating-ledger-must-stay-untouched"}\n';
      mkdirSync(dirname(operatingLedger), { recursive: true });
      writeFileSync(operatingLedger, sentinel, 'utf8');

      const p2 = runProbe(explicitLedger);
      expect(p2.status).toBe(0);
      const out2 = JSON.parse(p2.stdout.trim().split('\n').at(-1)!) as {
        defaultLedger: string;
        withoutLedgerRegistered: boolean | null;
        dispatchedRegistered: boolean | null;
        explicitRegistered: boolean | null;
      };
      expect(out2.defaultLedger).toBe(operatingLedger);
      expect(out2.withoutLedgerRegistered).toBe(false);
      expect(out2.dispatchedRegistered).toBe(false);
      expect(out2.explicitRegistered).toBe(true);
      expect(readFileSync(operatingLedger, 'utf8')).toBe(sentinel);

      expect(existsSync(explicitLedger)).toBe(true);
      const written = readFileSync(explicitLedger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      expect(written.length).toBe(1);
      expect(written[0].actor.id).toBe('win-logon:ElanousNexus@win-iso-box');
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(explicitDir, { recursive: true, force: true });
    }
  });
});
