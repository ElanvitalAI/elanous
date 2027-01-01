import { serviceHeld } from '../process/service-hold';
import { describe, expect, test, spyOn } from 'bun:test';
import { resolve, join, dirname } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, rmdirSync, renameSync, unlinkSync, utimesSync, readFileSync, lstatSync, readlinkSync, symlinkSync, existsSync, copyFileSync, chmodSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir, platform } from 'node:os';
import { argvReferencesVersion, assessRailSafe, childPath, createInstallDirSymlink, createWindowsStopProbe, defaultInstallRoot, defaultPruneVersions, installDevBuild, loadWinUpdateFileLockPolicy, normalizeInstallLinkTarget, procStatHoldsNothing, liveRestartBlocked, planVersionPrune, relayImportClosure, relinkInstallCurrent, rollbackDevInstall, rollbackTarget, runReleaseUpdate, runSelfUpdate, runUpdateForInstallation, serviceDefinitionPresent, updateRelay, versionCommit, type SelfUpdateDeps, type ReleaseUpdateDeps } from './self-update.js';
import { cleanupWindowsOldUpdateFiles } from '../instance/cli-bin.js';
import { installedCommandFixture } from '../ux-sim/sim-world/supervisors/self-update-exec-fixture.js';
import type { RestartNeededResult } from './nexus-restart-needed.js';

const checkout = resolve(import.meta.dir, '../..');
const readLinkTarget = (linkPath: string): string => normalizeInstallLinkTarget(readlinkSync(linkPath), linkPath);
const removeSymlink = (linkPath: string): void => {
  if (platform() !== 'win32') { rmSync(linkPath, { force: true }); return; }
  try { unlinkSync(linkPath); } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return;
    if (code === 'EPERM' || code === 'EACCES' || code === 'EISDIR') { rmdirSync(linkPath); return; }
    throw error;
  }
};
const sha = 'abcdef123456abcdef123456abcdef123456abcd';
function fixture(decision: RestartNeededResult = { exitCode: 11, verdict: 'restart' }) {
  const calls: string[] = [];
  const lines: string[] = [];
  let dirty = false;
  let installFails = false;
  const deps: SelfUpdateDeps = {
    cliRoot: checkout,
    git: (_cwd, args) => {
      calls.push(`git ${args.join(' ')}`);
      if (args.includes('--show-toplevel')) return { status: 0, stdout: `${checkout}\n`, stderr: '' };
      if (args.includes('--verify')) return { status: 0, stdout: `${sha}\n`, stderr: '' };
      return { status: dirty ? 1 : 0, stdout: '', stderr: '' };
    },
    decide: async (opts) => { calls.push(`decide ${opts.to} ${opts.cwd}`); return decision; },
    run: (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`);
      return { status: cmd === 'bash' && installFails ? 1 : 0, stderr: 'failed' };
    },
    installedVersion: () => '1.0.0-abcdef123456',
    pruneVersions: (plan) => { calls.push(`prune ${plan.current} ${plan.daemonSha} ${plan.keep}`); return { removed: [], kept: [] }; },
    verifyRestart: async (commit) => { calls.push(`verify ${commit}`); return { ok: true, daemonSha: commit }; },
    alert: (text) => { calls.push(`alert ${text.slice(0, 20)}`); },
    os: 'darwin',
    uid: 501,
    allowLiveRestart: true,
    out: { log: (s) => lines.push(s), error: (s) => lines.push(s) },
  };
  return { deps, calls, lines, setDirty: () => { dirty = true; }, failInstall: () => { installFails = true; } };
}

describe('runReleaseUpdate — release installer', () => {
  function setup() {
    const prefix = mkdtempSync(join(tmpdir(), 'elanous-release-update-'));
    const packageRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.1.0' }));
    const calls: Array<{ command: string; args: string[]; cwd: string; input?: string; env?: NodeJS.ProcessEnv }> = [];
    const urls: string[] = [];
    const lines: string[] = [];
    let installedVersion = '0.2.0';
    const deps: ReleaseUpdateDeps = {
      packageRoot,
      verifyRestart: async () => ({ ok: false }),
      fetchInstaller: async (url) => { urls.push(url); return 'echo verified installer'; },
      fetchLatestVersion: async () => '0.2.0',
      wait: async () => {},
      run: (command, args, cwd, input, env) => {
        calls.push({ command, args, cwd, input, env });
        if (command === 'bash') writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: installedVersion }));
        return { status: 0, stderr: '' };
      },
      os: 'darwin', uid: 501,
      out: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    };
    return { prefix, packageRoot, calls, urls, lines, deps, setInstalledVersion: (value: string) => { installedVersion = value; }, cleanup: () => rmSync(prefix, { recursive: true, force: true }) };
  }

  test('unknown latest refuses without running the installer, but an explicit version bypasses the probe', async () => {
    const f = setup();
    try {
      let probes = 0;
      const deps = { ...f.deps, fetchLatestVersion: async () => { probes++; throw new Error('offline'); } };
      const unknown = await runReleaseUpdate({}, deps);
      expect(unknown.exitCode).toBe(1);
      expect(f.calls).toEqual([]);
      expect(JSON.parse(readFileSync(join(f.prefix, 'install.json'), 'utf8')).version).toBe('0.1.0');
      f.setInstalledVersion('0.0.9');
      const explicit = await runReleaseUpdate({ version: '0.0.9' }, deps);
      expect(explicit.exitCode).toBe(0);
      expect(probes).toBe(1);
      expect(f.calls[0]?.env?.ELANOUS_VERSION).toBe('0.0.9');
      expect(f.calls[0]?.args).toContain('--allow-downgrade');
    } finally { f.cleanup(); }
  });

  test('the checked release is passed to the installer on both operating systems', async () => {
    for (const os of ['darwin', 'win32'] as const) {
      const f = setup();
      try {
        const result = await runReleaseUpdate({}, { ...f.deps, os, fetchLatestVersion: async () => '0.4.23',
          shell: { env: { NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: path => path.endsWith('pwsh.exe') },
          windowsStop: { probeState: () => ({ kind: 'stopped' }) } });
        expect(result.exitCode).toBe(0);
        expect(f.calls[0]?.env?.ELANOUS_VERSION).toBe('0.4.23');
        expect(f.calls[0]?.args).not.toContain('--allow-downgrade');
      } finally { f.cleanup(); }
    }
  });

  test('the desktop app is told the service is down on purpose from before the stop to the end, also when the install fails', async () => {
    for (const status of [0, 1] as const) {
      const f = setup();
      const serviceHoldDir = join(f.prefix, 'config');
      const seen: string[] = [];
      const look = (at: string) => { seen.push(`${at}:${serviceHeld(serviceHoldDir)}`); };
      try {
        const result = await runReleaseUpdate({}, { ...f.deps, os: 'win32', serviceHoldDir,
          shell: { env: { NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: path => path.endsWith('pwsh.exe') },
          windowsStop: { probeState: () => { look('stop'); return { kind: 'stopped' }; } },
          run: () => { look('install'); return { status, stderr: 'x' }; } });
        expect(seen).toEqual(['stop:true', 'install:true']);
        expect(result.exitCode).toBe(status);
        expect(serviceHeld(serviceHoldDir)).toBe(false);
      } finally { f.cleanup(); }
    }
  });

  test('win32 merges Path and PATH in insertion order before spawning', async () => {
    const f = setup();
    try {
      await runReleaseUpdate({}, { ...f.deps, os: 'win32',
        shell: { env: { NODE_ENV: 'test', Path: 'C:\\First', PATH: 'C:\\Tools' }, existsSync: path => path.endsWith('pwsh.exe') } });
      const env = f.calls[0]!.env!;
      expect(Object.keys(env).filter(key => /^path$/i.test(key))).toEqual(['PATH']);
      expect(env.PATH).toEndWith(';C:\\First;C:\\Tools');
    } finally { f.cleanup(); }
  });

  test('win32 prepends dirname(process.execPath) ahead of caller PATH when Bun directory is absent', async () => {
    const f = setup();
    try {
      await runReleaseUpdate({}, {
        ...f.deps,
        os: 'win32',
        shell: { env: { NODE_ENV: 'test', PATH: 'C:\\Windows\\System32' }, existsSync: (path) => path.endsWith('pwsh.exe') },
      });
      const env = f.calls[0]!.env!;
      expect(env.PATH).toBe(`${dirname(process.execPath)};C:\\Windows\\System32`);
      expect(env.PATH?.split(';')[0]).toBe(dirname(process.execPath));
    } finally { f.cleanup(); }
  });

  test('win32 surfaces rollback partial line as an honest user-facing partial-rollback failure', async () => {
    const f = setup();
    const exe = 'C:\\Tools\\pwsh.exe';
    const lockedInstallJson = join(f.prefix, 'install.json');
    try {
      const result = await runReleaseUpdate({}, {
        ...f.deps,
        os: 'win32',
        releaseBase: 'https://example.invalid/releases',
        shell: { env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: (path) => path === exe },
        windowsStop: { probeState: () => ({ kind: 'stopped' }) },
        run(command, args) {
          f.calls.push({ command, args, cwd: f.prefix });
          return {
            status: 1,
            stdout: [
              `WIN-LOCK-STEP: rollback partial ${lockedInstallJson}`,
            ].join('\n'),
            stderr: `ERROR: failed to write prefix install.json (sharing violation)`,
          };
        },
      });
      expect(result.exitCode).toBe(1);
      expect(result.installedVersion).toBeNull();
      expect(result.winFileLockSteps).toContainEqual({
        step: 'rollback',
        status: 'partial',
        target: lockedInstallJson,
      });
      expect(result.reason).toContain('install.json 복원 중 잠금');
      expect(result.reason).toContain(lockedInstallJson);
    } finally { f.cleanup(); }
  });

  test('win32 latest uses the release PowerShell script and removes it even on installer failure', async () => {
    const f = setup();
    const exe = 'C:\\Tools\\pwsh.exe';
    let script = '';
    try {
      const result = await runReleaseUpdate({}, {
        ...f.deps, os: 'win32', releaseBase: 'https://example.invalid/releases',
        shell: { env: { PATH: 'C:\\Tools' }, existsSync: path => path === exe },
        run(command, args) {
          script = args[args.indexOf('-File') + 1]!;
          f.calls.push({ command, args, cwd: f.prefix });
          return { status: 1, stderr: 'checksum mismatch' };
        },
      });
      expect(f.urls).toEqual(['https://example.invalid/releases/latest/download/install.ps1']);
      expect(f.calls.map(c => c.command)).toEqual([exe]);
      expect(script).toEndWith('install.ps1');
      expect(existsSync(script)).toBe(false);
      expect(result.reason).toBe('설치 실패: checksum mismatch');
      expect(result.exitCode).toBe(1);
      expect(JSON.parse(readFileSync(join(f.prefix, 'install.json'), 'utf8')).version).toBe('0.1.0');
    } finally { f.cleanup(); }
  });

  test('win32 file-lock policy clamps values from update-all.yaml and rejects malformed packs', () => {
    const prod = loadWinUpdateFileLockPolicy();
    expect(prod).toEqual({
      stopVerifyTimeoutMs: 15_000,
      stopVerifyPollMs: 500,
      stopVerifyMinMs: 100,
      stopVerifyMaxMs: 60_000,
      asidePrefix: '.old-',
    });
    const dir = mkdtempSync(join(tmpdir(), 'elanous-win-lock-policy-'));
    try {
      const clampedPath = join(dir, 'clamped.yaml');
      writeFileSync(clampedPath, [
        'version: 1',
        'win_update_file_lock:',
        '  stop_verify_timeout_ms: 999999',
        '  stop_verify_poll_ms: 500',
        '  stop_verify_min_ms: 100',
        '  stop_verify_max_ms: 2000',
        "  aside_prefix: '.old-'",
      ].join('\n'));
      expect(loadWinUpdateFileLockPolicy(clampedPath).stopVerifyTimeoutMs).toBe(2_000);
      const badPath = join(dir, 'bad.yaml');
      writeFileSync(badPath, 'version: 1\n');
      expect(() => loadWinUpdateFileLockPolicy(badPath)).toThrow(/win_update_file_lock/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('win32 stop-verify waits for owned daemon pid and records installer WIN-LOCK-STEP rows', async () => {
    const f = setup();
    const exe = 'C:\\Tools\\pwsh.exe';
    let polls = 0;
    let clockMs = 0;
    const requested: number[] = [];
    try {
      const result = await runReleaseUpdate({}, {
        ...f.deps,
        os: 'win32',
        releaseBase: 'https://example.invalid/releases',
        shell: { env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: (path) => path === exe },
        wait: async (ms) => { clockMs += ms; },
        windowsStop: {
          runningPid: () => (polls++ < 2 ? 5150 : null),
          requestStop: (pid) => { requested.push(pid); },
          now: () => clockMs,
        },
        run(command, args) {
          f.calls.push({ command, args, cwd: f.prefix });
          writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0' }));
          return {
            status: 0,
            stderr: '',
            stdout: [
              'WIN-LOCK-STEP: bun-rename-aside ok C:\\bun.exe.old-99',
              'WIN-LOCK-STEP: bun-copy ok C:\\bun.exe',
              'WIN-LOCK-STEP: shim-stage ok C:\\elanous.cmd.tmp-99',
              'WIN-LOCK-STEP: shim-swap ok C:\\elanous.cmd',
              'WIN-LOCK-STEP: junction-switch ok C:\\current',
            ].join('\n'),
          };
        },
      });
      expect(result.exitCode).toBe(0);
      expect(result.installedVersion).toBe('0.2.0');
      expect(requested).toEqual([5150]);
      expect(f.calls.map((c) => c.command)).toEqual([exe]);
      expect(result.winFileLockSteps?.map((r) => `${r.step}:${r.status}`)).toEqual([
        'stop-verify:ok',
        'bun-rename-aside:ok',
        'bun-copy:ok',
        'shim-stage:ok',
        'shim-swap:ok',
        'junction-switch:ok',
      ]);
    } finally { f.cleanup(); }
  });

  test('win32 stop-verify timeout aborts before invoking installer and preserves the old version', async () => {
    const f = setup();
    const exe = 'C:\\Tools\\pwsh.exe';
    let clockMs = 0;
    const requested: number[] = [];
    try {
      const result = await runReleaseUpdate({}, {
        ...f.deps,
        os: 'win32',
        releaseBase: 'https://example.invalid/releases',
        shell: { env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: (path) => path === exe },
        wait: async (ms) => { clockMs += ms; },
        windowsStop: {
          runningPid: () => 6260,
          requestStop: (pid) => { requested.push(pid); },
          now: () => clockMs,
        },
        run(command, args) {
          f.calls.push({ command, args, cwd: f.prefix });
          return { status: 0, stderr: '' };
        },
      });
      expect(result.exitCode).toBe(1);
      expect(result.installedVersion).toBeNull();
      expect(requested).toEqual([6260]);
      expect(f.calls).toEqual([]);
      expect(result.reason).toBe('정지 확인 시간 초과(daemon pid 6260, 15000ms): 변경 없음 — 옛 판 유지. 다음: eln nexus stop 실행 후 다시 시도');
      expect(result.winFileLockSteps?.map((r) => `${r.step}:${r.status}`)).toEqual(['stop-verify:timed-out']);
      expect(JSON.parse(readFileSync(join(f.prefix, 'install.json'), 'utf8')).version).toBe('0.1.0');
    } finally { f.cleanup(); }
  });

  test('win32 PID reuse: alive pid with mismatched image path, mismatched start time, or unreadable identity is never killed and aborts update', async () => {
    const exe = 'C:\\Tools\\pwsh.exe';
    const policy = loadWinUpdateFileLockPolicy();
    const expectedBun = 'C:\\Users\\pilot\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe';
    const recordedStartedAt = '2026-12-15T10:00:00.000Z';
    const recordedStartedAtMs = Date.parse(recordedStartedAt);

    for (const scenario of [
      {
        name: 'image-mismatch',
        inspect: () => ({ executablePath: 'C:\\Windows\\System32\\notepad.exe', startedAtMs: recordedStartedAtMs }),
        expectedReasonPart: 'image path mismatch',
      },
      {
        name: 'start-time-mismatch',
        inspect: () => ({ executablePath: expectedBun, startedAtMs: recordedStartedAtMs + 3_600_000 }),
        expectedReasonPart: 'start time mismatch',
      },
      {
        name: 'unreadable-identity',
        inspect: () => null,
        expectedReasonPart: 'live process identity unreadable',
      },
    ]) {
      const f = setup();
      try {
        const runtimeFile = join(f.prefix, 'nexus-runtime.json');
        writeFileSync(runtimeFile, JSON.stringify({ pid: 9410, startedAt: recordedStartedAt }));
        const killed: number[] = [];
        const probe = createWindowsStopProbe({
          prefix: f.prefix,
          policy,
          runtimePaths: [runtimeFile],
          expectedBunPaths: [expectedBun],
          isPidAlive: (pid) => pid === 9410,
          inspectProcess: scenario.inspect,
          killPid: (pid) => { killed.push(pid); },
        });
        const result = await runReleaseUpdate({}, {
          ...f.deps,
          os: 'win32',
          releaseBase: 'https://example.invalid/releases',
          shell: { env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: (path) => path === exe },
          windowsStop: probe,
          run(command, args) {
            f.calls.push({ command, args, cwd: f.prefix });
            return { status: 0, stderr: '' };
          },
        });
        expect(result.exitCode, scenario.name).toBe(1);
        expect(killed, scenario.name).toEqual([]);
        expect(f.calls, scenario.name).toEqual([]);
        expect(result.reason, scenario.name).toContain('신원 불확실');
        expect(result.reason, scenario.name).toContain('종료하지 않고 갱신 중단');
        expect(result.reason, scenario.name).toContain(scenario.expectedReasonPart);
        expect(result.winFileLockSteps?.map((r) => `${r.step}:${r.status}`), scenario.name).toEqual(['stop-verify:failed']);
        expect(JSON.parse(readFileSync(join(f.prefix, 'install.json'), 'utf8')).version).toBe('0.1.0');
      } finally { f.cleanup(); }
    }
  });

  test('win32 createWindowsStopProbe kills only when both image path and start time match runtime.json', async () => {
    const f = setup();
    const exe = 'C:\\Tools\\pwsh.exe';
    const policy = loadWinUpdateFileLockPolicy();
    const expectedBun = 'C:\\Users\\pilot\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe';
    const recordedStartedAt = '2026-12-15T10:00:00.000Z';
    const recordedStartedAtMs = Date.parse(recordedStartedAt);
    try {
      const runtimeFile = join(f.prefix, 'nexus-runtime.json');
      writeFileSync(runtimeFile, JSON.stringify({ pid: 7310, startedAt: recordedStartedAt }));
      let alive = true;
      let clockMs = 0;
      const killed: number[] = [];
      const probe = createWindowsStopProbe({
        prefix: f.prefix,
        policy,
        runtimePaths: [runtimeFile],
        expectedBunPaths: [expectedBun],
        isPidAlive: (pid) => pid === 7310 && alive,
        inspectProcess: () => ({ executablePath: expectedBun.toUpperCase(), startedAtMs: recordedStartedAtMs - 1_200 }),
        killPid: (pid) => { killed.push(pid); alive = false; },
        now: () => clockMs,
      });
      const result = await runReleaseUpdate({}, {
        ...f.deps,
        os: 'win32',
        releaseBase: 'https://example.invalid/releases',
        shell: { env: { ...process.env, NODE_ENV: 'test', PATH: 'C:\\Tools' }, existsSync: (path) => path === exe },
        wait: async (ms) => { clockMs += ms; },
        windowsStop: probe,
        run(command, args) {
          f.calls.push({ command, args, cwd: f.prefix });
          writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0' }));
          return { status: 0, stderr: '', stdout: 'WIN-LOCK-STEP: junction-switch ok C:\\current\n' };
        },
      });
      expect(result.exitCode).toBe(0);
      expect(killed).toEqual([7310]);
      expect(result.winFileLockSteps?.map((r) => `${r.step}:${r.status}`)).toEqual(['stop-verify:ok', 'junction-switch:ok']);
    } finally { f.cleanup(); }
  });

  test('win32 startup cleanup removes only owned unlocked .old-* files, skips locked ones, and preserves foo.old-123', () => {
    const dir = mkdtempSync(join(tmpdir(), 'elanous-win-old-cleanup-'));
    try {
      const active = join(dir, 'bun.exe');
      const freeOld = join(dir, 'bun.exe.old-111');
      const lockedOld = join(dir, 'elanous.cmd.old-222');
      const unrelatedOld = join(dir, 'foo.old-123');
      writeFileSync(active, 'active');
      writeFileSync(freeOld, 'old-free');
      writeFileSync(lockedOld, 'old-locked');
      writeFileSync(unrelatedOld, 'keep-me');
      const env = { ...process.env, NODE_ENV: 'test' };
      const noop = cleanupWindowsOldUpdateFiles(env, { platform: 'darwin', cleanupDirs: [dir] });
      expect(noop).toEqual({ removed: [], skipped: [] });
      expect(existsSync(freeOld)).toBe(true);

      const res = cleanupWindowsOldUpdateFiles(env, {
        platform: 'win32',
        cleanupDirs: [dir],
        unlink: (target) => {
          if (target === lockedOld) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          rmSync(target);
        },
      });
      expect(res.removed).toEqual([freeOld]);
      expect(res.skipped).toEqual([lockedOld]);
      expect(existsSync(active)).toBe(true);
      expect(existsSync(freeOld)).toBe(false);
      expect(existsSync(lockedOld)).toBe(true);
      expect(existsSync(unrelatedOld)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('decision-drift: the release install and prune decisions are identical for either shadow verdict', async () => {
    const original = debug.log.bind(debug);
    const verdicts: Array<{ result: unknown; commands: string[]; shadow: Record<string, unknown> }> = [];
    try {
      for (const held of [false, true]) {
        const f = setup();
        const versions = join(f.prefix, 'versions');
        const oldName = '0.1.0-111111111111';
        const staleName = '0.1.0-222222222222';
        const freshName = '0.2.0-333333333333';
        mkdirSync(join(versions, oldName), { recursive: true });
        mkdirSync(join(versions, staleName), { recursive: true });
        utimesSync(join(versions, staleName), new Date('2020-01-01'), new Date('2020-01-01'));
        writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: `versions/${oldName}`, commit: '111111111111' }));
        const shadow: Record<string, unknown>[] = [];
        const order: string[] = [];
        debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
          if (category === 'self-update.rail-safe' && event === 'shadow') {
            shadow.push({ ...(data ?? {}) });
            order.push('shadow');
          }
          return undefined;
        }) as typeof debug.log;
        const result = await runReleaseUpdate({ keep: 1 }, {
          ...f.deps,
          run: (command, args, cwd, input, env) => {
            order.push(command);
            f.calls.push({ command, args, cwd, input, env });
            if (command === 'bash') {
              mkdirSync(join(versions, freshName), { recursive: true });
              writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: `versions/${freshName}`, commit: '333333333333' }));
            }
            return { status: 0, stderr: '' };
          },
          pruneVersions: () => ({ removed: [], kept: [] }),
          listRailSafeProcesses: (pattern) => held && pattern.includes('222222222222')
            ? { status: 0, stdout: `node ${join(versions, staleName, 'bin/elanous.mjs')} run\n`, stderr: '' }
            : { status: 1, stdout: '', stderr: '' },
          isReleaseRunActive: () => false,
        });
        verdicts.push({ result, commands: f.calls.map((call) => call.command), shadow: shadow[0] ?? {} });
        expect(shadow).toHaveLength(1);
        expect(order).toEqual(['shadow', 'bash']);
        f.cleanup();
      }
    } finally { debug.log = original; }
    expect(verdicts.map(({ result, commands }) => ({ result, commands }))).toEqual([
      { result: verdicts[0]?.result, commands: ['bash'] },
      { result: verdicts[0]?.result, commands: ['bash'] },
    ]);
    expect(verdicts.map(({ shadow }) => shadow.wouldBlock)).toEqual([false, true]);
    expect(verdicts[1]?.shadow).toMatchObject({ reasons: ['held-version'], heldVersions: ['0.1.0-222222222222'], releaseRunActive: false });
  });

  test('production release path observes held versions and active release runs without changing install decisions', async () => {
    const original = debug.log.bind(debug);
    const observed: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const outcomes: Array<{ commands: string[]; result: unknown; shadow: Record<string, unknown> }> = [];
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      observed.push({ category, event, data: data ? { ...data } : undefined });
      return undefined;
    }) as typeof debug.log;
    try {
      for (const [held, releaseActive] of [[false, false], [true, false], [false, true], [true, true]] as const) {
        const f = setup();
        const versions = join(f.prefix, 'versions');
        const current = '0.1.0-111111111111';
        const stale = '0.1.0-222222222222';
        mkdirSync(join(versions, current), { recursive: true });
        mkdirSync(join(versions, stale), { recursive: true });
        utimesSync(join(versions, stale), new Date('2020-01-01'), new Date('2020-01-01'));
        writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: `versions/${current}`, commit: '111111111111' }));
        const before = observed.length;
        const result = await runReleaseUpdate({ keep: 1 }, {
          ...f.deps,
          run: (command, args, cwd, input, env) => {
            f.calls.push({ command, args, cwd, input, env });
            if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0' }));
            return { status: 0, stderr: '' };
          },
          listRailSafeProcesses: (pattern) => {
            const isHeldProbe = pattern.includes('222222222222');
            if (isHeldProbe && held) return { status: 0, stdout: `node ${join(versions, stale, 'bin/elanous.mjs')} serve\n`, stderr: '' };
            if (pattern.includes('release') && releaseActive) return { status: 0, stdout: 'bun bin/elanous.mjs release resume\n', stderr: '' };
            return { status: 1, stdout: '', stderr: '' };
          },
          pruneVersions: () => ({ removed: [], kept: [current] }),
        });
        const entries = observed.slice(before).filter((entry) => entry.category === 'self-update.rail-safe' && entry.event === 'shadow');
        expect(entries).toHaveLength(1);
        expect(entries[0]?.data).toEqual({
          wouldBlock: held || releaseActive,
          reasons: [...(held ? ['held-version'] : []), ...(releaseActive ? ['release-run-active'] : [])],
          heldVersions: held ? [stale] : [],
          releaseRunActive: releaseActive,
        });
        outcomes.push({ commands: f.calls.map((call) => call.command), result, shadow: entries[0]?.data ?? {} });
        f.cleanup();
      }
      expect(outcomes.map(({ commands }) => commands)).toEqual([['bash'], ['bash'], ['bash'], ['bash']]);
      expect(outcomes.map(({ result }) => result)).toEqual([outcomes[0]?.result, outcomes[0]?.result, outcomes[0]?.result, outcomes[0]?.result]);
      expect(outcomes.map(({ shadow }) => shadow.wouldBlock)).toEqual([false, true, true, true]);
    } finally { debug.log = original; }
  });

  test('uses install.json prefix and latest installer, passing script on stdin without changing PATH', async () => {
    const f = setup();
    try {
      const kicked: string[] = [];
      const result = await runReleaseUpdate({}, { ...f.deps, kickDocsIndex: async (prefix) => { await new Promise((r) => setTimeout(r, 20)); kicked.push(prefix); } });
      expect(kicked).toEqual([f.prefix]);
      expect(f.urls).toEqual(['https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh']);
      expect(f.calls).toEqual([{ command: 'bash', args: ['-s', '--', '--yes', '--no-modify-path', '--prefix', f.prefix], cwd: f.prefix, input: 'echo verified installer', env: { ELANOUS_VERSION: '0.2.0', ELANOUS_INSTALL_SOURCE: '', ELANOUS_RELEASE_BASE: 'https://github.com/ElanvitalAI/elanous/releases' } }]);
      expect(result).toMatchObject({ exitCode: 0, installedVersion: '0.2.0', restarted: false });
    } finally { f.cleanup(); }
  });

  test('retries a transient latest installer fetch failure before installing', async () => {
    const f = setup();
    const urls: string[] = [];
    const waits: number[] = [];
    let installerFetches = 0;
    try {
      const result = await runReleaseUpdate({}, {
        ...f.deps,
        fetchInstaller: async (url) => {
          urls.push(url);
          if (installerFetches++ === 0) throw new Error('HTTP 503');
          return 'echo verified installer';
        },
        wait: async (milliseconds) => { waits.push(milliseconds); },
      });
      expect(result).toMatchObject({ exitCode: 0, installedVersion: '0.2.0' });
      expect(urls).toEqual([
        'https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh',
        'https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh',
      ]);
      expect(waits).toEqual([1_000]);
      expect(f.calls).toHaveLength(1);
    } finally { f.cleanup(); }
  });

  test('latest installer retries are bounded and pinned-version downloads remain single-shot', async () => {
    const latest = setup();
    const latestWaits: number[] = [];
    let latestCalls = 0;
    try {
      const result = await runReleaseUpdate({}, {
        ...latest.deps,
        fetchInstaller: async () => { latestCalls++; throw new Error('HTTP 503'); },
        wait: async (milliseconds) => { latestWaits.push(milliseconds); },
      });
      expect(result.exitCode).toBe(1);
      expect(latestCalls).toBe(3);
      expect(latestWaits).toEqual([1_000, 2_000]);
      expect(latest.calls).toHaveLength(0);
    } finally { latest.cleanup(); }

    const pinned = setup();
    let pinnedCalls = 0;
    const pinnedWaits: number[] = [];
    try {
      const result = await runReleaseUpdate({ version: '0.2.0-rc.1' }, {
        ...pinned.deps,
        fetchInstaller: async () => { pinnedCalls++; throw new Error('HTTP 503'); },
        wait: async (milliseconds) => { pinnedWaits.push(milliseconds); },
      });
      expect(result.exitCode).toBe(1);
      expect(pinnedCalls).toBe(1);
      expect(pinnedWaits).toEqual([]);
      expect(pinned.calls).toHaveLength(0);
    } finally { pinned.cleanup(); }
  });

  test('version-specific release and explicit restart use selected tag and service', async () => {
    const f = setup();
    f.setInstalledVersion('0.2.0-rc.1');
    try {
      const result = await runReleaseUpdate({ version: '0.2.0-rc.1', restart: true, json: true }, f.deps);
      expect(f.urls).toEqual(['https://github.com/ElanvitalAI/elanous/releases/download/v0.2.0-rc.1/install.sh']);
      expect(f.calls[0]?.env).toEqual({ ELANOUS_VERSION: '0.2.0-rc.1', ELANOUS_INSTALL_SOURCE: '', ELANOUS_RELEASE_BASE: 'https://github.com/ElanvitalAI/elanous/releases' });
      expect(f.calls[1]).toEqual({ command: 'launchctl', args: ['kickstart', '-k', 'gui/501/com.elanous.nexus'], cwd: f.prefix, input: undefined, env: undefined });
      expect(result).toMatchObject({ exitCode: 0, installedVersion: '0.2.0-rc.1', restarted: true });
      expect(JSON.parse(f.lines[0]!)).toEqual(result);
    } finally { f.cleanup(); }
  });

  test('the same build again skips the restart; a new build still restarts', async () => {
    for (const [after, restarts] of [[{ version: '0.2.0', versionDir: 'versions/0.2.0', commit: 'a' }, false], [{ version: '0.2.0', versionDir: 'versions/0.2.0-0123456789ab', commit: 'b' }, true]] as const) {
      const f = setup();
      try {
        writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/0.2.0', commit: 'a' }));
        const result = await runReleaseUpdate({ version: '0.2.0', restart: true }, { ...f.deps, run: (command, args, cwd, input, env) => {
          f.calls.push({ command, args, cwd, input, env });
          if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify(after));
          return { status: 0, stderr: '' };
        } });
        expect(result).toMatchObject({ exitCode: 0, installedVersion: '0.2.0', restarted: restarts });
        expect(f.calls.map((call) => call.command)).toEqual(restarts ? ['bash', 'launchctl'] : ['bash']);
        if (!restarts) expect(result.reason).toBe('already at 0.2.0 · restart skipped');
      } finally { f.cleanup(); }
    }
  });

  test.each(['healthy', 'unhealthy', 'wrong-sha', 'same', 'no-restart'] as const)('release trigger registration gates on new build and verified health: %s', async (scenario) => {
    const f = setup();
    const events: string[] = [];
    const old = { version: '0.1.0', versionDir: 'versions/old', commit: 'aaaaaaaaaaaa' };
    const next = scenario === 'same' ? old : { version: '0.2.0', versionDir: 'versions/new', commit: 'bbbbbbbbbbbb' };
    try {
      writeFileSync(join(f.prefix, 'install.json'), JSON.stringify(old));
      await runReleaseUpdate({ restart: scenario !== 'no-restart' }, { ...f.deps,
        run: (command, args, cwd) => { events.push(command); if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify(next)); return { status: 0, stderr: '' }; },
        verifyRestart: async () => { events.push('health'); return { ok: scenario !== 'unhealthy', daemonSha: scenario === 'wrong-sha' ? old.commit : next.commit }; },
        triggerRegisterRunner: () => { events.push('register'); return { status: 0, stdout: '', stderr: '' }; },
      });
      expect(events.includes('register')).toBe(scenario === 'healthy');
      if (scenario === 'healthy') expect(events.indexOf('register')).toBeGreaterThan(events.indexOf('health'));
      if (scenario === 'same' || scenario === 'no-restart') expect(events).not.toContain('health');
    } finally { f.cleanup(); }
  });

  test('requested prerelease mismatch fails before service restart', async () => {
    const f = setup();
    try {
      const result = await runReleaseUpdate({ version: '0.2.0-rc.1', restart: true }, f.deps);
      expect(result).toMatchObject({ exitCode: 1, installedVersion: null, restarted: false });
      expect(result.reason).toContain('요청 0.2.0-rc.1, 설치 0.2.0');
      expect(f.calls.map((call) => call.command)).toEqual(['bash']);
    } finally { f.cleanup(); }
  });

  test('no install marker, unsafe version and fetch failure do not execute installer', async () => {
    const f = setup();
    try {
      expect((await runReleaseUpdate({ version: '../bad' }, f.deps)).exitCode).toBe(2);
      expect((await runReleaseUpdate({}, { ...f.deps, exists: () => false })).exitCode).toBe(2);
      const failed = await runReleaseUpdate({}, { ...f.deps, fetchInstaller: async () => { throw new Error('offline'); } });
      expect(failed).toMatchObject({ exitCode: 1, restarted: false });
      expect(failed.reason).toContain('offline');
      expect(f.calls).toHaveLength(0);
    } finally { f.cleanup(); }
  });

  test.skipIf(platform() !== 'darwin')('release pruning preserves current and previous versions and obeys --keep', async () => {
    const f = setup();
    const versions = join(f.prefix, 'versions');
    mkdirSync(join(versions, 'a'));
    mkdirSync(join(versions, 'b'));
    mkdirSync(join(versions, 'c'));
    for (const name of ['a', 'b', 'old']) utimesSync(join(versions, name), new Date('2020-01-01'), new Date('2020-01-01'));
    utimesSync(join(versions, 'c'), new Date('2021-01-01'), new Date('2021-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/c' }));
      return { status: 0, stderr: '' };
    };
    const idle = {
      listPruneProcesses: () => ({ status: 0, stdout: `${process.pid} ${process.getuid!()} bun test\n`, stderr: '' }),
      scanPruneProcess: (pid: string) => ({ status: 0, stdout: `p${pid}\nfcwd\nn${f.prefix}\nftxt\nn${process.execPath}\n`, stderr: '' }),
    };
    try {
      const result = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...idle });
      expect(result.prune).toMatchObject({ kept: expect.arrayContaining(['old', 'c']), removed: expect.arrayContaining(['a', 'b']) });
      expect(result.prune?.skipped).toBeUndefined();
      expect(existsSync(join(versions, 'a'))).toBe(false);
      expect(existsSync(join(versions, 'c'))).toBe(true);
    } finally { f.cleanup(); }
  });

  test.skipIf(platform() !== 'darwin')('release pruning holds every candidate when the injected scan is scope-incomplete', async () => {
    const f = setup();
    const versions = join(f.prefix, 'versions');
    mkdirSync(join(versions, 'a'));
    mkdirSync(join(versions, 'c'));
    utimesSync(join(versions, 'a'), new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/c' }));
      return { status: 0, stderr: '' };
    };
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    try {
      const result = await runReleaseUpdate({ keep: 1 }, {
        ...f.deps,
        listPruneProcesses: () => ({ status: 0, stdout: `${process.pid} ${process.getuid!()} bun\n`, stderr: '' }),
        scanPruneProcess: () => ({ status: 1, stdout: '', stderr: 'cwd/executable unavailable' }),
      });
      expect(result.prune).toMatchObject({ kept: expect.arrayContaining(['a', 'c']), removed: [] });
      expect(existsSync(join(versions, 'a'))).toBe(true);
      expect(reasons.filter((line) => line.includes('prune kept a'))).toEqual([expect.stringContaining('process scan unavailable: lsof scope incomplete')]);
    } finally { observation.mockRestore(); f.cleanup(); }
  });

  test.skipIf(platform() !== 'darwin')('release pruning holds candidates when ps scope cannot be parsed', async () => {
    const f = setup();
    const versions = join(f.prefix, 'versions');
    const busy = join(versions, 'busy');
    mkdirSync(busy);
    mkdirSync(join(versions, 'newer'));
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/newer' }));
      return { status: 0, stderr: '' };
    };
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    try {
      const result = await runReleaseUpdate({ keep: 1 }, { ...f.deps, listPruneProcesses: () => ({ status: 0, stdout: `1 0\ninvalid row\n`, stderr: '' }) });
      expect(result.prune).toMatchObject({ kept: expect.arrayContaining(['busy']), removed: [] });
      expect(existsSync(busy)).toBe(true);
      expect(reasons.filter((line) => line.includes('prune kept busy'))).toEqual([expect.stringContaining('lsof scope incomplete')]);
    } finally { observation.mockRestore(); f.cleanup(); }
  });

  test.skipIf(platform() !== 'darwin')('release pruning probes an own-UID process individually and deletes only after a complete unused scan', async () => {
    const f = setup();
    const busy = join(f.prefix, 'versions', 'busy');
    mkdirSync(busy);
    mkdirSync(join(f.prefix, 'versions', 'newer'));
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/newer' }));
      return { status: 0, stderr: '' };
    };
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    let referenced = true;
    let readable = true;
    const probe = {
      listPruneProcesses: () => ({ status: 0, stdout: `${process.pid} ${process.getuid!()}\n`, stderr: '' }),
      scanPruneProcess: (pid: string) => readable
        ? { status: 0, stdout: `p${pid}\nfcwd\nn${referenced ? busy : f.prefix}\nftxt\nn${process.execPath}\n`, stderr: '' }
        : { status: 1, stdout: '', stderr: 'permission denied' },
    };
    try {
      const first = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...probe });
      expect(first.prune?.kept).toContain('busy');
      expect(reasons.filter((line) => line.includes('prune kept busy'))).toEqual([expect.stringContaining(`live pid=${process.pid} cwd`)]);
      expect(existsSync(busy)).toBe(true);
      readable = false;
      const unreadable = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...probe });
      expect(unreadable.prune?.kept).toContain('busy');
      expect(existsSync(busy)).toBe(true);
      expect(reasons.at(-1)).toContain('process scan unavailable');
      readable = true;
      referenced = false;
      const second = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...probe });
      expect(second.prune?.removed).toContain('busy');
      expect(existsSync(busy)).toBe(false);
    } finally { observation.mockRestore(); f.cleanup(); }
  }, 60_000);

  test.skipIf(platform() !== 'darwin')('release pruning keeps a live child cwd and removes it after the child exits (injected scan)', async () => {
    const f = setup();
    const versions = join(f.prefix, 'versions');
    const busy = join(versions, 'busy');
    const newer = join(versions, 'newer');
    mkdirSync(busy);
    mkdirSync(newer);
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/newer' }));
      return { status: 0, stderr: '' };
    };
    const pid = String(process.pid);
    let live = true;
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const scan = {
      listPruneProcesses: () => ({ status: 0, stdout: `${pid} ${process.getuid!()} bun\n`, stderr: '' }),
      scanPruneProcess: () => ({ status: 0, stdout: `p${pid}\nfcwd\nn${live ? busy : f.prefix}\nftxt\nn${process.execPath}\n`, stderr: '' }),
    };
    try {
      const first = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...scan });
      expect(reasons.filter((line) => line.includes('prune kept busy'))).toEqual([expect.stringContaining(`live pid=${pid} cwd`)]);
      expect(first.prune).toMatchObject({ kept: expect.arrayContaining(['busy']), removed: [] });
      expect(existsSync(busy)).toBe(true);
      live = false;
      const second = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...scan });
      expect(second.prune?.removed).toContain('busy');
      expect(existsSync(busy)).toBe(false);
    } finally { observation.mockRestore(); f.cleanup(); }
  });

  test.skipIf(platform() !== 'darwin')('release pruning keeps a live child executable and removes it after the child exits (injected scan)', async () => {
    const f = setup();
    const versions = join(f.prefix, 'versions');
    const busy = join(versions, 'busy');
    mkdirSync(busy);
    mkdirSync(join(versions, 'newer'));
    const executable = join(busy, 'bun');
    writeFileSync(executable, '');
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old' }));
    f.deps.run = (command) => {
      if (command === 'bash') writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/newer' }));
      return { status: 0, stderr: '' };
    };
    const pid = String(process.pid);
    let live = true;
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const scan = {
      listPruneProcesses: () => ({ status: 0, stdout: `${pid} ${process.getuid!()} bun\n`, stderr: '' }),
      scanPruneProcess: () => ({ status: 0, stdout: `p${pid}\nfcwd\nn${f.prefix}\nftxt\nn${live ? executable : process.execPath}\n`, stderr: '' }),
    };
    try {
      const first = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...scan });
      expect(reasons.filter((line) => line.includes('prune kept busy'))).toEqual([expect.stringContaining(`live pid=${pid} exe`)]);
      expect(first.prune).toMatchObject({ kept: expect.arrayContaining(['busy']), removed: [] });
      expect(existsSync(executable)).toBe(true);
      live = false;
      const second = await runReleaseUpdate({ keep: 1 }, { ...f.deps, ...scan });
      expect(second.prune?.removed).toContain('busy');
      expect(existsSync(busy)).toBe(false);
    } finally { observation.mockRestore(); f.cleanup(); }
  });

  test('internal revision tag accepts package.json version only on a tailnet install source', async () => {
    const f = setup();
    const internal = 'https://mbp.tail42c899.ts.net/elanous-internal';
    writeFileSync(join(f.prefix, 'install.json'), JSON.stringify({ version: '0.1.0', source: `${internal}/latest/download/elanous.tgz` }));
    f.setInstalledVersion('0.2.0');
    try {
      const result = await runReleaseUpdate({ version: '0.2.0-abcdef123456' }, f.deps);
      expect(f.urls).toEqual([`${internal}/download/v0.2.0-abcdef123456/install.sh`]);
      expect(f.calls[0]?.env?.ELANOUS_RELEASE_BASE).toBe(internal);
      expect(result).toMatchObject({ exitCode: 0, installedVersion: '0.2.0', releaseBaseSource: 'install-source' });
    } finally { f.cleanup(); }
  });

  test('release failure alerts once when requested, including a download failure', async () => {
    const f = setup();
    const alerts: string[] = [];
    try {
      const failed = await runReleaseUpdate({ alert: true }, { ...f.deps, alert: (text) => alerts.push(text), fetchInstaller: async () => { throw new Error('offline'); } });
      expect(failed.exitCode).toBe(1);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toContain('offline');
      expect(f.calls).toHaveLength(0);
    } finally { f.cleanup(); }
  });

  test('installer and restart failure report failure without claiming restart', async () => {
    const f = setup();
    try {
      const failed = await runReleaseUpdate({ restart: true }, { ...f.deps, run: () => ({ status: 7, stderr: 'install failed' }) });
      expect(failed).toMatchObject({ exitCode: 1, installedVersion: null, restarted: false });
      expect(failed.reason).toContain('install failed');
      const restarted = await runReleaseUpdate({ restart: true }, { ...f.deps, run: (command, args, cwd, input, env) => {
        f.calls.push({ command, args, cwd, input, env });
        return { status: command === 'bash' ? 0 : 1, stderr: 'service failed' };
      } });
      expect(restarted).toMatchObject({ exitCode: 1, installedVersion: '0.1.0', restarted: false });
      expect(restarted.reason).toContain('service failed');
    } finally { f.cleanup(); }
  });
});

describe('self-update installation routing', () => {
  test('installed CLI forwards --alert and --keep; explicit checkout keeps its existing options', async () => {
    const prefix = mkdtempSync(join(tmpdir(), 'elanous-update-options-'));
    const packageRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.1.0', versionDir: 'versions/old', source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz' }));
    const alerts: string[] = [];
    const plans: Array<{ current: string; previous: string; keep: number; prefix: string }> = [];
    const f = fixture();
    try {
      const releaseDeps: ReleaseUpdateDeps = {
        out: { log: () => {}, error: () => {} },
        alert: (text) => alerts.push(text),
        fetchInstaller: async () => 'echo installer',
        fetchLatestVersion: async () => '0.2.0',
        run: (command) => {
          if (command === 'bash') writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.2.0', versionDir: 'versions/new' }));
          return { status: command === 'bash' ? 0 : 1, stderr: 'restart failed' };
        },
        pruneVersions: (plan) => { plans.push(plan); return { removed: [], kept: ['old', 'new'] }; },
        os: 'darwin', uid: 501,
      };
      const release = await runUpdateForInstallation({ restart: true, alert: true, keep: 7 }, { cliRoot: packageRoot, release: releaseDeps });
      expect(release).toMatchObject({ exitCode: 1, installedVersion: '0.2.0', restarted: false });
      expect(plans).toEqual([{ current: 'new', previous: 'old', keep: 7, prefix }]);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toContain('restart failed');
      const checkoutResult = await runUpdateForInstallation({ from: checkout, keep: 5, alert: true }, { cliRoot: packageRoot, checkout: f.deps });
      expect(checkoutResult.exitCode).toBe(0);
      expect(f.calls).toContain('prune 1.0.0-abcdef123456  5');
      expect(f.calls.some((call) => call.startsWith('alert'))).toBe(false);
    } finally { rmSync(prefix, { recursive: true, force: true }); }
  });

  test('installed CLI selects the release installer; an explicit checkout keeps the git path', async () => {
    const prefix = mkdtempSync(join(tmpdir(), 'elanous-update-routing-'));
    const packageRoot = join(prefix, 'versions', '0.1.0', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.1.0', source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz' }));
    const releaseCalls: string[] = [];
    const f = fixture();
    const isWin = platform() === 'win32';
    const winPwsh = 'C:\\Tools\\pwsh.exe';
    try {
      const release = await runUpdateForInstallation({ version: '0.2.0', restart: false }, {
        cliRoot: packageRoot,
        release: {
          out: { log: () => {}, error: () => {} },
          ...(isWin ? { shell: { env: { PATH: 'C:\\Tools' }, existsSync: (p: string) => p === winPwsh } } : {}),
          fetchInstaller: async (url) => { releaseCalls.push(url); return 'echo installer'; },
          run: (command) => { releaseCalls.push(command); writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.2.0' })); return { status: 0, stderr: '' }; },
        },
        checkout: f.deps,
      });
      expect(release).toMatchObject({ exitCode: 0, installedVersion: '0.2.0', restarted: false });
      expect(releaseCalls).toEqual(isWin
        ? ['https://github.com/ElanvitalAI/elanous/releases/download/v0.2.0/install.ps1', winPwsh]
        : ['https://github.com/ElanvitalAI/elanous/releases/download/v0.2.0/install.sh', 'bash']);
      expect(f.calls).toEqual([]);
      const checkoutResult = await runUpdateForInstallation({ from: checkout }, { cliRoot: packageRoot, checkout: f.deps });
      expect(checkoutResult).toMatchObject({ exitCode: 0, installedVersion: '1.0.0-abcdef123456' });
      expect(f.calls).toContain(`bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`);
      expect(releaseCalls).toHaveLength(2);
    } finally { rmSync(prefix, { recursive: true, force: true }); }
  });
});

describe('self-update routing by install source (2026-09-25 🅣)', () => {
  function installed(source: string | undefined) {
    const prefix = mkdtempSync(join(tmpdir(), 'elanous-update-source-'));
    const packageRoot = join(prefix, 'versions', '1.0.0-abcdef123456', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '1.0.0', ...(source === undefined ? {} : { source }) }));
    return { prefix, packageRoot };
  }

  test('an app ownership marker protects even a URL release source without invoking an installer', async () => {
    const inst = installed('https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz');
    const record = JSON.stringify({ version: '1.0.0', source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz', owner: 'desktop-app' });
    writeFileSync(join(inst.prefix, 'install.json'), record);
    const lines: string[] = [];
    let fetched = false;
    try {
      const result = await runUpdateForInstallation({}, { cliRoot: inst.packageRoot,
        checkout: { out: { log: line => lines.push(line), error: () => {} } },
        release: { fetchInstaller: async () => { fetched = true; return ''; } } });
      expect(result.exitCode).toBe(0);
      expect(lines).toEqual(['Update from the app: Elanous → Check for Updates… / 앱에서 업데이트: Elanous → 업데이트 확인…']);
      expect(fetched).toBe(false);
      expect(readFileSync(join(inst.prefix, 'install.json'), 'utf8')).toBe(record);
    } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
  });

  test('installed --dry-run does not invoke either installer or change install.json/current for release and checkout sources', async () => {
    for (const source of ['https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz', checkout]) {
      const inst = installed(source);
      const currentTarget = 'versions/1.0.0-abcdef123456';
      symlinkSync(join('versions', '1.0.0-abcdef123456'), join(inst.prefix, 'current'), 'dir');
      const installJsonBefore = readFileSync(join(inst.prefix, 'install.json'), 'utf8');
      const calls: string[] = [];
      const releaseLogs: string[] = [];
      const checkoutLogs: string[] = [];
      const routesToRelease = /^https?:\/\//.test(source);
      try {
        const result = await runUpdateForInstallation({ dryRun: true, json: true }, {
          cliRoot: inst.packageRoot,
          release: {
            out: { log: (line) => releaseLogs.push(line), error: () => {} },
            fetchInstaller: async () => { calls.push('fetch'); return 'installer'; },
            run: (command) => { calls.push(command); return { status: 0, stderr: '' }; },
          },
          checkout: {
            out: { log: (line) => checkoutLogs.push(line), error: () => {} },
            run: (command) => { calls.push(command); return { status: 0, stderr: '' }; },
          },
        });

        expect(result).toMatchObject({ exitCode: 0, installedVersion: '1.0.0', restarted: false });
        expect(result.reason).toContain('dry-run');
        expect(calls).toEqual([]);
        expect(routesToRelease ? releaseLogs : checkoutLogs).toEqual([JSON.stringify(result)]);
        expect(routesToRelease ? checkoutLogs : releaseLogs).toEqual([]);
        expect(readFileSync(join(inst.prefix, 'install.json'), 'utf8')).toBe(installJsonBefore);
        expect(readLinkTarget(join(inst.prefix, 'current'))).toBe(currentTarget);
      } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
    }
  });

  test('installed --dry-run keeps invalid source and versioned checkout fail-closed without writes', async () => {
    for (const [source, options] of [['not-a-source', { dryRun: true }], [checkout, { dryRun: true, version: '0.2.0' }]] as const) {
      const inst = installed(source);
      const currentTarget = 'versions/1.0.0-abcdef123456';
      symlinkSync(join('versions', '1.0.0-abcdef123456'), join(inst.prefix, 'current'), 'dir');
      const installJsonBefore = readFileSync(join(inst.prefix, 'install.json'), 'utf8');
      const calls: string[] = [];
      try {
        const result = await runUpdateForInstallation(options, {
          cliRoot: inst.packageRoot,
          release: { fetchInstaller: async () => { calls.push('fetch'); return 'installer'; }, run: (command) => { calls.push(command); return { status: 0, stderr: '' }; } },
          checkout: { run: (command) => { calls.push(command); return { status: 0, stderr: '' }; } },
        });

        expect(result).toMatchObject({ exitCode: 2, installedVersion: null });
        expect(result.reason).toContain('설치 출처');
        expect(calls).toEqual([]);
        expect(readFileSync(join(inst.prefix, 'install.json'), 'utf8')).toBe(installJsonBefore);
        expect(readLinkTarget(join(inst.prefix, 'current'))).toBe(currentTarget);
      } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
    }
  });

  test('installed release --dry-run does not fall back to the checkout sink when its selected sink is absent', async () => {
    const inst = installed('https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz');
    const checkoutLogs: string[] = [];
    const consoleLogs: string[] = [];
    const consoleSpy = spyOn(console, 'log').mockImplementation((line: string) => { consoleLogs.push(line); });
    try {
      const result = await runUpdateForInstallation({ dryRun: true, json: true }, {
        cliRoot: inst.packageRoot,
        release: {
          fetchInstaller: async () => { throw new Error('dry-run must not fetch'); },
          run: () => { throw new Error('dry-run must not install'); },
        },
        checkout: { out: { log: (line) => checkoutLogs.push(line), error: () => {} } },
      });

      expect(result).toMatchObject({ exitCode: 0, installedVersion: '1.0.0', restarted: false });
      expect(checkoutLogs).toEqual([]);
      expect(consoleLogs).toEqual([JSON.stringify(result)]);
    } finally {
      consoleSpy.mockRestore();
      rmSync(inst.prefix, { recursive: true, force: true });
    }
  });

  test('a checkout-sourced install (this machine: source = pilot checkout) updates from that checkout, never from a release', async () => {
    const f = fixture();
    const inst = installed(checkout);
    const releaseCalls: string[] = [];
    try {
      const result = await runUpdateForInstallation({ keep: 3 }, {
        cliRoot: inst.packageRoot,
        release: { out: { log: () => {}, error: () => {} }, fetchInstaller: async (url) => { releaseCalls.push(url); return 'x'; } },
        checkout: f.deps,
      });
      expect(releaseCalls).toEqual([]);
      expect(result.exitCode).toBe(0);
      expect(f.calls).toContain(`bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`);
    } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
  });

  test('an install with no readable source stops with rc 2 and names --from — it does not guess', async () => {
    const f = fixture();
    const inst = installed(undefined);
    const logs: string[] = [];
    try {
      const result = await runUpdateForInstallation({}, { cliRoot: inst.packageRoot, checkout: { ...f.deps, out: { log: (t: string) => logs.push(t), error: () => {} } } });
      expect(result.exitCode).toBe(2);
      expect(result.reason).toContain('--from');
      expect(f.calls).toEqual([]);
    } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
  });

  test('release base follows install source, preserves public source and refuses tailnet to public env', async () => {
    const tailBase = 'https://mbp.tail42c899.ts.net/elanous-internal';
    const publicBase = 'https://github.com/ElanvitalAI/elanous/releases';
    const inst = installed(`${tailBase}/latest/download/elanous.tgz`);
    const lines: string[] = [];
    const urls: string[] = [];
    const old = process.env.ELANOUS_RELEASE_BASE;
    delete process.env.ELANOUS_RELEASE_BASE;
    try {
      const deps: ReleaseUpdateDeps = {
        packageRoot: inst.packageRoot,
        out: { log: (line) => lines.push(line), error: () => {} },
        fetchInstaller: async (url) => { urls.push(url); throw new Error('injected download stop'); },
        fetchLatestVersion: async () => '1.0.0',
        wait: async () => {},
      };
      const installerScript = platform() === 'win32' ? 'install.ps1' : 'install.sh';
      const tail = await runUpdateForInstallation({ json: true }, { cliRoot: inst.packageRoot, release: deps });
      expect(urls).toEqual(Array(3).fill(`${tailBase}/latest/download/${installerScript}`));
      expect(tail).toMatchObject({ exitCode: 1, releaseBase: tailBase, releaseBaseSource: 'install-source' });
      expect(JSON.parse(lines.at(-1)!)).toEqual(tail);
      writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ source: `${tailBase}/download/v0.2.3-abcdef123456/elanous.tgz` }));
      await runReleaseUpdate({ version: '0.2.3-abcdef123456' }, deps);
      expect(urls.at(-1)).toBe(`${tailBase}/download/v0.2.3-abcdef123456/${installerScript}`);
      writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ source: `${publicBase}/latest/download/elanous.tgz` }));
      const publicResult = await runReleaseUpdate({ json: true }, deps);
      expect(urls.at(-1)).toBe(`${publicBase}/latest/download/${installerScript}`);
      expect(publicResult).toMatchObject({ releaseBase: publicBase, releaseBaseSource: 'install-source' });
      expect(JSON.parse(lines.at(-1)!)).toEqual(publicResult);
      writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ source: `${tailBase}/latest/download/elanous.tgz` }));
      process.env.ELANOUS_RELEASE_BASE = publicBase;
      const refused = await runUpdateForInstallation({ json: true }, { cliRoot: inst.packageRoot, release: deps });
      expect(refused).toMatchObject({ exitCode: 2, releaseBase: publicBase, releaseBaseSource: 'env' });
      expect(refused.reason).toContain('내부 설치본');
      expect(JSON.parse(lines.at(-1)!)).toEqual(refused);
      expect(urls).toHaveLength(7);
      const option = await runReleaseUpdate({ json: true }, { ...deps, releaseBase: publicBase });
      expect(option).toMatchObject({ exitCode: 2, releaseBase: publicBase, releaseBaseSource: 'option' });
      expect(urls).toHaveLength(7);
    } finally {
      if (old === undefined) delete process.env.ELANOUS_RELEASE_BASE;
      else process.env.ELANOUS_RELEASE_BASE = old;
      rmSync(inst.prefix, { recursive: true, force: true });
    }
  });

  test('the release installer URL follows ELANOUS_RELEASE_BASE (mirror or file:// fixture)', async () => {
    const inst = installed('file:///tmp/rel/latest/download/elanous.tgz');
    const urls: string[] = [];
    try {
      await runReleaseUpdate({}, {
        packageRoot: inst.packageRoot, releaseBase: 'file:///tmp/rel/', out: { log: () => {}, error: () => {} },
        fetchInstaller: async (url) => { urls.push(url); throw new Error('stop here'); },
        fetchLatestVersion: async () => '1.0.0',
        wait: async () => {},
      });
      const installerScript = platform() === 'win32' ? 'install.ps1' : 'install.sh';
      expect(urls).toEqual(Array(3).fill(`file:///tmp/rel/latest/download/${installerScript}`));
    } finally { rmSync(inst.prefix, { recursive: true, force: true }); }
  });
});

describe('self-update — injected commands only', () => {
  test('decides before installation, restarts exactly once after successful install with consent', async () => {
    const f = fixture();
    const result = await runSelfUpdate({ restart: true, json: true }, f.deps);
    expect(result).toMatchObject({ exitCode: 0, installedVersion: '1.0.0-abcdef123456', restarted: true, decision: { verdict: 'restart' } });
    expect(f.calls).toEqual([
      'git rev-parse --show-toplevel', 'git rev-parse --verify HEAD', 'git diff --quiet HEAD --',
      `decide ${sha} ${checkout}`, 'bun install --frozen-lockfile', 'bun install --frozen-lockfile', 'bun bin/elanous.mjs nexus build', `bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`,
      'prune 1.0.0-abcdef123456  3', 'launchctl kickstart -k gui/501/com.elanous.nexus', 'verify abcdef123456',
    ]);
    expect(JSON.parse(f.lines[0]!)).toEqual(result);
  });
  test('installs root then PWA dependencies before build, using each checkout cwd', async () => {
    const f = fixture();
    const calls: Array<{ args: string[]; cwd: string }> = [];
    const run = f.deps.run!;
    f.deps.run = (cmd, args, cwd, options) => {
      calls.push({ args, cwd });
      return run(cmd, args, cwd, options);
    };
    await runSelfUpdate({}, f.deps);
    expect(calls.slice(0, 4)).toEqual([
      { args: ['install', '--frozen-lockfile'], cwd: checkout },
      { args: ['install', '--frozen-lockfile'], cwd: join(checkout, 'apps/pwa') },
      { args: ['bin/elanous.mjs', 'nexus', 'build'], cwd: checkout },
      { args: [join(checkout, 'scripts/install.sh'), '--no-modify-path'], cwd: checkout },
    ]);
  });

  test.each([checkout, join(checkout, 'apps/pwa')])('failed dependency install in %s leaves the old version untouched', async (failedDir) => {
    const f = fixture();
    const calls: string[] = [];
    const alerts: string[] = [];
    f.deps.run = (cmd, args, cwd) => {
      calls.push(`${cmd} ${args.join(' ')} @ ${cwd}`);
      return { status: cwd === failedDir ? 1 : 0, stderr: cwd === failedDir ? 'first line\nlast diagnostic\n' : '' };
    };
    const result = await runSelfUpdate({ restart: true, alert: true }, {
      ...f.deps,
      alert: (text) => alerts.push(text),
      installedVersion: () => { throw new Error('must not inspect installed version'); },
      pruneVersions: () => { throw new Error('must not prune'); },
      verifyRestart: async () => { throw new Error('must not restart'); },
    });
    expect(result).toMatchObject({ exitCode: 1, installedVersion: null, restarted: false, reason: '의존 설치 실패: last diagnostic' });
    expect(calls).toEqual(failedDir === checkout
      ? [`bun install --frozen-lockfile @ ${checkout}`]
      : [`bun install --frozen-lockfile @ ${checkout}`, `bun install --frozen-lockfile @ ${join(checkout, 'apps/pwa')}`]);
    expect(alerts).toHaveLength(1);
  });

  test('a failed PWA build returns and logs the last 40 output lines without installing, relinking or restarting', async () => {
    const f = fixture();
    const alerts: string[] = [];
    const sideEffects: string[] = [];
    const seen: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const originalDebugLog = debug.log.bind(debug);
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      seen.push({ category, event, data });
      return undefined;
    }) as typeof debug.log;
    const output = Array.from({ length: 45 }, (_, i) => `build line ${i + 1}`).join('\n');
    try {
      f.deps.run = (cmd, args, cwd, options) => {
        if (args[0] === 'install') return { status: 0, stderr: '' };
        expect([cmd, args, cwd, options]).toEqual(['bun', ['bin/elanous.mjs', 'nexus', 'build'], checkout, { timeout: 900_000, env: { ELANOUS_PWA_INSTALL_BUILD: '1' } }]);
        f.calls.push('bun build failed');
        return { status: 1, stdout: 'stdout ignored\n', stderr: output };
      };
      const result = await runSelfUpdate({ restart: true, alert: true }, {
        ...f.deps,
        installedVersion: () => { sideEffects.push('installedVersion'); return 'new'; },
        pruneVersions: () => { sideEffects.push('prune'); return { removed: [], kept: [] }; },
        relinkCurrent: () => { sideEffects.push('relink'); },
        verifyRestart: async () => { sideEffects.push('verify'); return { ok: true }; },
        alert: (text) => alerts.push(text),
      });
      const expectedTail = Array.from({ length: 40 }, (_, i) => `build line ${i + 6}`).join('\n');
      expect(result).toMatchObject({ exitCode: 1, installedVersion: null, restarted: false, reason: `PWA 빌드 실패: ${expectedTail}` });
      expect(result.pwaBuiltCommit).toBeUndefined();
      expect(f.calls).toContain('bun build failed');
      expect(sideEffects).toEqual([]);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toContain(result.reason);
      expect(seen).toContainEqual({ category: 'self-update', event: 'build-failed', data: { stage: 'pwa-build', commit: sha.slice(0, 12), tail: expectedTail } });
    } finally { debug.log = originalDebugLog; }
  });

  test.each([false, true])('a failed install retains its last 40 output lines and commit in failure log (throws=%s)', async (throws) => {
    const f = fixture();
    const seen: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const originalDebugLog = debug.log.bind(debug);
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      seen.push({ category, event, data });
      return undefined;
    }) as typeof debug.log;
    const output = Array.from({ length: 45 }, (_, i) => `install line ${i + 1}`).join('\n');
    try {
      f.deps.run = (cmd, args) => {
        if (cmd === 'bun' && args[0] === 'bin/elanous.mjs') return { status: 0, stderr: '' };
        if (args[0] === 'install') return { status: 0, stderr: '' };
        if (throws) throw new Error(output);
        return { status: 1, stderr: output };
      };
      const result = await runSelfUpdate({ restart: true }, f.deps);
      const expectedTail = Array.from({ length: 40 }, (_, i) => `install line ${i + 6}`).join('\n');
      expect(result).toMatchObject({ exitCode: 1, installedVersion: null, restarted: false, reason: `설치 실패: ${expectedTail}` });
      expect(seen).toContainEqual({ category: 'self-update', event: 'build-failed', data: { stage: 'install', commit: sha.slice(0, 12), tail: expectedTail } });
    } finally { debug.log = originalDebugLog; }
  });

  test('failure reason is bounded to 4000 Unicode code points while debug event keeps the full tail', async () => {
    const f = fixture();
    const seen: Array<{ category: string; event: string; data?: Record<string, unknown> }> = [];
    const originalDebugLog = debug.log.bind(debug);
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => { seen.push({ category, event, data }); return undefined; }) as typeof debug.log;
    const output = Array.from({ length: 40 }, (_, i) => `${i === 39 ? '🙂' : 'x'.repeat(120)}${i}`).join('\n');
    try {
      f.deps.run = (cmd, args) => args[0] === 'install' ? { status: 0, stderr: '' } : { status: 1, stderr: output };
      const result = await runSelfUpdate({}, f.deps);
      expect(Array.from(result.reason).length).toBeLessThanOrEqual('PWA 빌드 실패: '.length + 4_000);
      expect(result.reason).not.toContain('�');
      expect(seen.find((entry) => entry.event === 'build-failed')?.data?.tail).toBe(output.split(/\r?\n/).filter((line) => line.trim()).slice(-40).join('\n'));
    } finally { debug.log = originalDebugLog; }
  });

  test('a successful build precedes install and carries checkout HEAD and build timestamp through JSON result', async () => {
    const f = fixture();
    f.deps.run = (cmd, args, cwd, options) => {
      f.calls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'bun' && args[0] !== 'install') {
        expect([args, cwd, options]).toEqual([['bin/elanous.mjs', 'nexus', 'build'], checkout, { timeout: 900_000, env: { ELANOUS_PWA_INSTALL_BUILD: '1' } }]);
      }
      return { status: 0, stderr: '' };
    };
    const before = Date.now();
    const result = await runSelfUpdate({ json: true }, f.deps);
    expect(f.calls.filter((c) => c === 'bun bin/elanous.mjs nexus build')).toHaveLength(1);
    expect(f.calls.indexOf('bun bin/elanous.mjs nexus build')).toBeLessThan(f.calls.indexOf(`bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`));
    expect(result.pwaBuiltCommit).toBe(sha.slice(0, 12));
    expect(Date.parse(result.pwaBuiltAt!)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(result.pwaBuiltAt!)).toBeLessThanOrEqual(Date.now());
    expect(JSON.parse(f.lines[0]!)).toEqual(result);
  });

  test('explicit --skip-pwa-build preserves the checkout install path without running a build', async () => {
    const f = fixture();
    f.deps.run = (cmd, args) => {
      if (cmd === 'bun') expect(args).toEqual(['install', '--frozen-lockfile']);
      f.calls.push(`${cmd} ${args.join(' ')}`);
      return { status: 0, stderr: '' };
    };
    const result = await runSelfUpdate({ skipPwaBuild: true }, f.deps);
    expect(result).toMatchObject({ exitCode: 0, installedVersion: '1.0.0-abcdef123456' });
    expect(result.pwaBuiltCommit).toBeUndefined();
    expect(result.pwaBuiltAt).toBeUndefined();
    expect(f.calls).toContain(`bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`);
    expect(f.calls.filter((call) => call === 'bun install --frozen-lockfile')).toHaveLength(1);
  });

  test('installation routing forwards explicit skip to the checkout', async () => {
    const f = fixture();
    f.deps.run = (cmd, args) => {
      if (cmd === 'bun') expect(args).toEqual(['install', '--frozen-lockfile']);
      f.calls.push(`${cmd} ${args.join(' ')}`);
      return { status: 0, stderr: '' };
    };
    const result = await runUpdateForInstallation({ from: checkout, skipPwaBuild: true }, { checkout: f.deps });
    expect(result.exitCode).toBe(0);
    expect(f.calls).toContain(`bash ${join(checkout, 'scripts/install.sh')} --no-modify-path`);
    expect(f.calls.filter((call) => call.startsWith('bun '))).toEqual(['bun install --frozen-lockfile']);
  });

  test('no --restart means no service command and an explicit reason', async () => {
    const f = fixture();
    const result = await runSelfUpdate({}, f.deps);
    expect(result).toMatchObject({ exitCode: 0, restarted: false });
    expect(result.reason).toContain('--restart 없음');
    expect(f.calls.filter((s) => s.startsWith('launchctl'))).toHaveLength(0);
    expect(f.lines).toHaveLength(1);
  });
  test('none does not restart with --restart', async () => {
    const f = fixture({ exitCode: 0, verdict: 'none' });
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result.restarted).toBe(false);
    expect(f.calls.some((s) => s.startsWith('launchctl'))).toBe(false);
  });
  // 2026-09-28 — PWA 만 바뀐 판을 깔고 재시작하지 않자 운영이 옛 PWA 를 계속 서빙했다(넥서스는 부팅 때의 판 디렉터리를 읽는다).
  test('build (PWA-only) restarts with --restart — the running nexus serves its boot-time version dir', async () => {
    const f = fixture({ exitCode: 10, verdict: 'build' });
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(f.calls.some((s) => s.startsWith('launchctl'))).toBe(true);
    expect(result.restarted).toBe(true);
  });
  test('build without --restart installs but does not restart', async () => {
    const f = fixture({ exitCode: 10, verdict: 'build' });
    const result = await runSelfUpdate({}, f.deps);
    expect(result.restarted).toBe(false);
    expect(f.calls.some((s) => s.startsWith('launchctl'))).toBe(false);
  });
  test('unknown exit 2 installs but never restarts; preserves reason', async () => {
    const f = fixture({ exitCode: 2, reason: '데몬 무응답' });
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result).toMatchObject({ exitCode: 0, restarted: false });
    expect(result.reason).toContain('데몬 무응답');
    expect(f.calls.some((s) => s.startsWith('launchctl'))).toBe(false);
  });
  test('failed installation exits 1 without restarting', async () => {
    const f = fixture(); f.failInstall();
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result.exitCode).toBe(1);
    expect(result.restarted).toBe(false);
    expect(f.calls.some((s) => s.startsWith('launchctl'))).toBe(false);
  });
  test('tracked changes reject before deciding or installing', async () => {
    const f = fixture(); f.setDirty();
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result.exitCode).toBe(2);
    expect(f.calls.some((s) => s.startsWith('decide') || s.startsWith('bash'))).toBe(false);
  });
  test('missing checkout rejects with reason', async () => {
    const f = fixture();
    const result = await runSelfUpdate({ from: '/nonexistent-elanous-self-update-checkout' }, f.deps);
    expect(result.exitCode).toBe(2);
    expect(result.reason).toContain('체크아웃 없음');
    expect(f.calls).toHaveLength(0);
  });
  test('installation thrown error stops restart with exit 1', async () => {
    const f = fixture();
    f.deps.run = () => { throw new Error('spawn failed'); };
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result).toMatchObject({ exitCode: 1, restarted: false });
    expect(result.reason).toContain('spawn failed');
  });
  test('restart failure exits 1 and reports installed version without claiming restart', async () => {
    const f = fixture();
    f.deps.run = (cmd, args) => {
      f.calls.push(`${cmd} ${args.join(' ')}`);
      return { status: cmd === 'launchctl' ? 1 : 0, stderr: 'service failed' };
    };
    const result = await runSelfUpdate({ restart: true }, f.deps);
    expect(result).toMatchObject({ exitCode: 1, installedVersion: '1.0.0-abcdef123456', restarted: false });
    expect(result.reason).toContain('service failed');
  });
  test('linux restarts via systemctl user', async () => {
    const f = fixture(); f.deps.os = 'linux';
    await runSelfUpdate({ restart: true }, f.deps);
    expect(f.calls.at(-2)).toBe('systemctl --user restart elanous-nexus');
    expect(f.calls.at(-1)).toBe('verify abcdef123456');
  });
});

// 🆕 2026-09-24 — 크론 PATH(/usr/bin:/bin)에도 설치기가 지금의 bun 을 찾게.
describe('childPath', () => {
  test('prepends the running bun directory once and keeps the rest', () => {
    expect(childPath({ PATH: '/usr/bin:/bin' }, '/Users/me/.bun/bin/bun')).toBe('/Users/me/.bun/bin:/usr/bin:/bin');
    expect(childPath({ PATH: '/Users/me/.bun/bin:/usr/bin' }, '/Users/me/.bun/bin/bun')).toBe('/Users/me/.bun/bin:/usr/bin');
    expect(childPath({}, '/opt/bun/bin/bun')).toBe('/opt/bun/bin');
  });
});

// 🆕 2026-09-24 — 야간 자동이 하룻밤 한 판(641MB)씩 쌓는다.
describe('assessRailSafe — shadow predicate', () => {
  const versionsDir = '/install/versions';
  const entries = [
    { name: '1.0.0-111111111111', mtimeMs: 3 },
    { name: '1.0.0-222222222222', mtimeMs: 1 },
    { name: '1.0.0-333333333333', mtimeMs: 2 },
  ];
  const input = (overrides: Partial<Parameters<typeof assessRailSafe>[0]> = {}) => ({
    entries,
    current: '1.0.0-333333333333',
    daemonSha: '111111111',
    keep: 1,
    versionsDir,
    listProcesses: () => ({ status: 1, stdout: '', stderr: '' }),
    isReleaseRunActive: () => false,
    ...overrides,
  });

  test('a process argv naming a planned-to-prune version reports held-version', () => {
    const result = assessRailSafe(input({
      listProcesses: (pattern) => ({ status: 0, stdout: `${versionsDir}/1.0.0-222222222222/bin/elanous.mjs ${pattern}\n`, stderr: '' }),
    }));
    expect(result).toEqual({ wouldBlock: true, reasons: ['held-version'], heldVersions: ['1.0.0-222222222222'], releaseRunActive: false });
  });

  test('a sibling version path that only shares the candidate prefix is not held', () => {
    const stalePath = join(versionsDir, '1.0.0-222222222222');
    const result = assessRailSafe(input({
      listProcesses: (pattern) => pattern.includes('release')
        ? { status: 1, stdout: '', stderr: '' }
        : { status: 0, stdout: `node ${stalePath}9/bin/elanous.mjs serve\n`, stderr: '' },
    }));
    expect(result).toEqual({ wouldBlock: false, reasons: [], heldVersions: [], releaseRunActive: false });
  });

  test('an active release run reports release-run-active', () => {
    expect(assessRailSafe(input({ isReleaseRunActive: () => true }))).toMatchObject({
      wouldBlock: true, reasons: ['release-run-active'], heldVersions: [], releaseRunActive: true,
    });
  });

  test('resolves pgrep PID-only output to argv for held versions and release runs', () => {
    const commands = new Map([
      ['12345', `${versionsDir}/1.0.0-222222222222/bin/elanous.mjs serve`],
      ['67890', 'bun bin/elanous.mjs release run'],
    ]);
    const result = assessRailSafe(input({
      listProcesses: (pattern) => ({
        status: 0,
        stdout: pattern.includes('release') ? '67890\n' : '12345\n',
        stderr: '',
      }),
      readProcessCommand: (pid) => commands.get(pid) ?? null,
      isReleaseRunActive: undefined,
    }));
    expect(result).toEqual({
      wouldBlock: true,
      reasons: ['held-version', 'release-run-active'],
      heldVersions: ['1.0.0-222222222222'],
      releaseRunActive: true,
    });
  });

  test('reports exact shadow verdicts from argv probes for all process combinations', () => {
    const stalePath = join(versionsDir, '1.0.0-222222222222');
    const queried: string[] = [];
    const assess = (heldCommand: string | null, releaseCommand: string | null) => assessRailSafe(input({
      listProcesses: (pattern) => {
        queried.push(pattern);
        const command = pattern.includes('release') ? releaseCommand : heldCommand;
        return command ? { status: 0, stdout: `${command}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' };
      },
      isReleaseRunActive: undefined,
    }));

    expect(assess(`${stalePath}/bin/elanous.mjs serve`, null)).toEqual({
      wouldBlock: true, reasons: ['held-version'], heldVersions: ['1.0.0-222222222222'], releaseRunActive: false,
    });
    expect(assess(null, 'bun bin/elanous.mjs release run')).toEqual({
      wouldBlock: true, reasons: ['release-run-active'], heldVersions: [], releaseRunActive: true,
    });
    expect(assess(`${stalePath}/bin/elanous.mjs serve`, 'bun bin/elanous.mjs release resume')).toEqual({
      wouldBlock: true, reasons: ['held-version', 'release-run-active'], heldVersions: ['1.0.0-222222222222'], releaseRunActive: true,
    });
    expect(assess(null, null)).toEqual({ wouldBlock: false, reasons: [], heldVersions: [], releaseRunActive: false });
    expect(queried).toContain(platform() === 'win32' ? '\\\\install\\\\versions\\\\1\\.0\\.0-222222222222' : '/install/versions/1\\.0\\.0-222222222222');
    expect(queried).toContain('release[[:space:]]+(run|resume)');
  });

  test('win32 seam: matches Windows backslash and forward-slash version paths while rejecting sibling prefixes', () => {
    const winDir = 'C:\\Users\\demo\\AppData\\Local\\elanous\\versions';
    const winHeld = `${winDir}\\1.0.0-222222222222`;
    expect(argvReferencesVersion(`node ${winHeld}\\bin\\elanous.mjs run`, winHeld, 'win32')).toBe(true);
    expect(argvReferencesVersion('node c:/Users/demo/AppData/Local/elanous/versions/1.0.0-222222222222/bin/elanous.mjs serve', winHeld, 'win32')).toBe(true);
    expect(argvReferencesVersion(`node ${winHeld}9\\bin\\elanous.mjs run`, winHeld, 'win32')).toBe(false);
    expect(argvReferencesVersion('node /install/versions/1.0.0-222222222222\\bin\\elanous.mjs', '/install/versions/1.0.0-222222222222', 'darwin')).toBe(false);
    expect(assessRailSafe(input({
      os: 'win32',
      versionsDir: winDir,
      listProcesses: (pattern) => pattern.includes('222222222222')
        ? { status: 0, stdout: `node ${winHeld}\\bin\\elanous.mjs serve\n`, stderr: '' }
        : { status: 1, stdout: '', stderr: '' },
    }))).toEqual({
      wouldBlock: true,
      reasons: ['held-version'],
      heldVersions: ['1.0.0-222222222222'],
      releaseRunActive: false,
    });
  });

  test('an injected process scan resolves a live argv for a held version and release run, and an absent scan blocks nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-rail-safe-process-'));
    const versions = join(root, 'versions');
    const heldName = '1.0.0-222222222222';
    const heldPath = join(versions, heldName);
    mkdirSync(heldPath, { recursive: true });
    const base = {
      entries: [
        { name: '1.0.0-111111111111', mtimeMs: 3 },
        { name: heldName, mtimeMs: 1 },
        { name: '1.0.0-333333333333', mtimeMs: 2 },
      ],
      current: '1.0.0-333333333333',
      daemonSha: '111111111',
      keep: 1,
      versionsDir: versions,
    };
    try {
      expect(assessRailSafe({
        ...base,
        listProcesses: () => ({ status: 0, stdout: '4242\n', stderr: '' }),
        readProcessCommand: () => `${heldPath}/bin/elanous.mjs serve release resume`,
      })).toEqual({
        wouldBlock: true,
        reasons: ['held-version', 'release-run-active'],
        heldVersions: [heldName],
        releaseRunActive: true,
      });
      expect(assessRailSafe({
        ...base,
        listProcesses: () => ({ status: 1, stdout: '', stderr: 'pgrep: command not found' }),
        readProcessCommand: () => null,
      })).toEqual({ wouldBlock: false, reasons: [], heldVersions: [], releaseRunActive: false });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('no held version and no release run does not block', () => {
    expect(assessRailSafe(input())).toEqual({ wouldBlock: false, reasons: [], heldVersions: [], releaseRunActive: false });
  });
});

describe('planVersionPrune', () => {
  const e = (name: string, mtimeMs: number) => ({ name, mtimeMs });
  const list = [
    e('1.0.0-111111111111', 1), e('1.0.0-222222222222', 2), e('1.0.0-333333333333-dirty', 3),
    e('1.0.0-444444444444', 4), e('1.0.0-555555555555', 5), e('1.0.0-666666666666', 6),
  ];
  test('keeps current, the daemon version and the newest N; removes the rest', () => {
    const r = planVersionPrune(list, '1.0.0-666666666666', '111111111', 2);
    expect(r.kept.sort()).toEqual(['1.0.0-111111111111', '1.0.0-555555555555', '1.0.0-666666666666']);
    expect(r.removed.sort()).toEqual(['1.0.0-222222222222', '1.0.0-333333333333-dirty', '1.0.0-444444444444']);
  });
  test('does not delete interrupted deletion folders when the daemon version is unknown', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-interrupted-'));
    const interrupted = join(root, '.deleting-old-copy');
    mkdirSync(interrupted);
    try {
      const outcome = defaultPruneVersions({ current: 'missing', daemonSha: '', keep: 1 }, root);
      expect(outcome.removed).toEqual([]);
      expect(existsSync(interrupted)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('removes nothing when the daemon version is unknown or absent', () => {
    expect(planVersionPrune(list, '1.0.0-666666666666', '', 2)).toMatchObject({ removed: [], skipped: expect.stringContaining('데몬 판 모름') });
    expect(planVersionPrune(list, '1.0.0-666666666666', 'deadbeef', 2)).toMatchObject({ removed: [], skipped: expect.stringContaining('목록에 없음') });
    expect(planVersionPrune(list, '1.0.0-777777777777', '111111111', 2)).toMatchObject({ removed: [], skipped: expect.stringContaining('current') });
  });
  test.skipIf(platform() !== 'darwin')('checkout pruning keeps live child cwd and executable, and deletes both after exit (injected scan)', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-checkout-prune-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333', '1.0.0-444444444444', '1.0.0-555555555555'];
    for (const [index, name] of names.entries()) {
      mkdirSync(join(root, name));
      utimesSync(join(root, name), new Date(2020, 0, index + 1), new Date(2020, 0, index + 1));
    }
    const busy = join(root, names[1]!);
    const executable = join(root, names[2]!, 'bun');
    writeFileSync(executable, '');
    utimesSync(join(root, names[2]!), new Date('1970-01-01'), new Date('1970-01-01'));
    const cwdPid = String(process.pid);
    let live = true;
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const uid = process.getuid!();
    const prune = () => defaultPruneVersions({ current: names[4]!, daemonSha: '111111111', keep: 1 }, root,
      () => ({ status: 0, stdout: `${cwdPid} ${uid} bun\n`, stderr: '' }),
      (pid) => ({
        status: 0,
        stdout: `p${pid}\nfcwd\nn${live ? busy : root}\nftxt\nn${live ? executable : process.execPath}\n`,
        stderr: '',
      }));
    try {
      const first = prune();
      expect(reasons).toContainEqual(expect.stringContaining(`live pid=${cwdPid} cwd`));
      expect(first.kept).toEqual(expect.arrayContaining([names[1], names[2]]));
      expect(first.removed).not.toContain(names[2]);
      expect(first.removed).toContain(names[3]);
      expect(existsSync(busy)).toBe(true);
      expect(existsSync(executable)).toBe(true);
      live = false;
      const second = prune();
      expect(second.removed).toEqual(expect.arrayContaining([names[1], names[2]]));
      expect(existsSync(busy)).toBe(false);
      expect(existsSync(executable)).toBe(false);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });
  test('Linux /proc stat: zombies and kernel threads hold nothing; a live user process does', () => {
    expect(procStatHoldsNothing('2 (kthreadd) S 0 0 0 0 -1 2129984 0 0 0 0')).toBe(true);
    expect(procStatHoldsNothing('17 (kworker/0:1-events) I 2 0 0 0 -1 69238880 0 0')).toBe(true);
    expect(procStatHoldsNothing('900 (node (worker)) Z 1 900 900 0 -1 4194560 0 0')).toBe(true);
    expect(procStatHoldsNothing('901 (bun) S 1 901 901 34816 901 4194560 1200 0')).toBe(false);
  });

  test.skipIf(platform() !== 'darwin')('checkout pruning holds a version named in another UID argv; only an unreadable argv is count-only', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-other-argv-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333', '1.0.0-444444444444'];
    for (const [index, name] of names.entries()) {
      mkdirSync(join(root, name));
      utimesSync(join(root, name), new Date(2020, 0, index + 1), new Date(2020, 0, index + 1));
    }
    const busy = join(root, names[1]!);
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    let argv = `${busy}/bin/elanous.mjs nexus run`;
    const prune = () => defaultPruneVersions({ current: names[3]!, daemonSha: '111111111', keep: 1 }, root,
      () => ({ status: 0, stdout: `4242 0 ${argv}\n4343 0 (launchd)\n`, stderr: '' }),
      () => { throw new Error('other-UID processes must not be probed with lsof'); });
    try {
      const first = prune();
      expect(first.kept).toContain(names[1]);
      expect(first.removed).toEqual([names[2]]);
      expect(existsSync(busy)).toBe(true);
      expect(reasons).toContainEqual(expect.stringContaining(`prune kept ${names[1]} — live pid=4242 argv`));
      expect(reasons).toContainEqual(expect.stringContaining('1 other-UID process(es) not inspectable'));
      // Every candidate held: the count-only line is still observed.
      expect(defaultPruneVersions({ current: names[3]!, daemonSha: '111111111', keep: 1 }, root,
        () => ({ status: 0, stdout: `4242 0 ${argv}\n4343 0 (launchd)\n`, stderr: '' }),
        () => { throw new Error('unused'); })).toMatchObject({ removed: [] });
      expect(reasons.at(-1)).toContain('prune removed none — 1 other-UID process(es) not inspectable');
      // A sibling prefix (…-2222222222229) is not the version folder.
      argv = `${busy}9/bin/elanous.mjs`;
      expect(prune().removed).toEqual([names[1]]);
      expect(existsSync(busy)).toBe(false);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  test.skipIf(platform() !== 'darwin')('checkout pruning skips a zombie and holds a live parenthesized own-UID process', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-zombie-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333'];
    for (const name of names) mkdirSync(join(root, name));
    const stale = join(root, names[1]!);
    utimesSync(stale, new Date('2020-01-01'), new Date('2020-01-01'));
    const uid = process.getuid!();
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const probed: string[] = [];
    const states = new Map<string, string>();
    const blocked = new Set<string>();
    const prune = (rows: string) => defaultPruneVersions({ current: names[2]!, daemonSha: '111111111', keep: 1 }, root,
      () => ({ status: 0, stdout: rows, stderr: '' }),
      (pid) => {
        probed.push(pid);
        if (blocked.has(pid)) return { status: 1, stdout: '', stderr: 'permission denied' };
        return { status: 0, stdout: `p${pid}\nfcwd\nn${process.cwd()}\nftxt\nn${process.execPath}\n`, stderr: '' };
      },
      (pid) => ({ status: 0, stdout: `${states.get(pid) ?? 'S'}\n`, stderr: '' }));
    try {
      states.set('900', 'Z');
      const skipped = prune(`900 ${uid} (node)\n${process.pid} ${uid} bun test\n`);
      expect(skipped.removed).toContain(names[1]);
      expect(probed).not.toContain('900');
      expect(existsSync(stale)).toBe(false);
      mkdirSync(stale);
      utimesSync(stale, new Date('2020-01-01'), new Date('2020-01-01'));
      probed.length = 0;
      states.set('901', 'S');
      blocked.add('901');
      const held = prune(`901 ${uid} (node)\n${process.pid} ${uid} bun test\n`);
      expect(held.removed).toEqual([]);
      expect(held.kept).toContain(names[1]);
      expect(probed).toContain('901');
      expect(existsSync(stale)).toBe(true);
      expect(reasons.some((line) => line.includes('process scan unavailable'))).toBe(true);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  test.skipIf(platform() !== 'darwin')('checkout pruning holds an own-UID executable and an unreadable own-UID process', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-other-uid-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333'];
    for (const name of names) mkdirSync(join(root, name));
    const busy = join(root, names[1]!);
    writeFileSync(join(busy, 'bun'), 'executable');
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    let readable = true;
    const prune = () => defaultPruneVersions({ current: names[2]!, daemonSha: '111111111', keep: 1 }, root,
      () => ({ status: 0, stdout: `${process.pid} ${process.getuid!()}\n`, stderr: '' }),
      (pid) => readable
        ? { status: 0, stdout: `p${pid}\nfcwd\nn${process.cwd()}\nftxt\nn${join(busy, 'bun')}\n`, stderr: '' }
        : { status: 1, stdout: '', stderr: 'permission denied' });
    try {
      expect(prune()).toMatchObject({ removed: [], kept: expect.arrayContaining([names[1]]) });
      expect(reasons).toEqual([expect.stringContaining(`live pid=${process.pid} exe`)]);
      readable = false;
      expect(prune()).toMatchObject({ removed: [], kept: expect.arrayContaining([names[1]]) });
      expect(reasons).toHaveLength(2);
      expect(reasons[1]).toContain('process scan unavailable');
      expect(existsSync(busy)).toBe(true);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  // POSIX/macOS-only (skip on win32/linux): tests injected ps/lsof (-F pfn) scope & process.getuid(); Windows relies on OS open-file/cwd locks.
  test.skipIf(platform() !== 'darwin')('checkout pruning keeps a referenced cwd and removes it after the injected scan no longer names it; a missing scan prunes nothing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-cwd-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333'];
    for (const name of names) mkdirSync(join(root, name));
    const busy = join(root, names[1]!);
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    const child = spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n"); const stop = () => process.exit(0); process.on("SIGTERM", stop); process.on("SIGINT", stop); setInterval(() => {}, 1000)'], { cwd: busy, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('child did not report ready')), 5000);
      child.stdout?.once('data', () => { clearTimeout(timer); resolve(); });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`child exited before ready: ${code}`)); });
    });
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const live = () => child.exitCode === null && !child.killed;
    const prune = () => defaultPruneVersions({ current: names[2]!, daemonSha: '111111111', keep: 1 }, root,
      () => ({ status: 0, stdout: `${live() ? child.pid : process.pid} ${process.getuid!()}\n`, stderr: '' }),
      (pid) => ({ status: 0, stdout: `p${pid}\nfcwd\nn${live() ? busy : process.cwd()}\nftxt\nn${process.execPath}\n`, stderr: '' }),
      () => ({ status: 0, stdout: 'S\n', stderr: '' }));
    const waitExit = async (): Promise<void> => {
      const started = Date.now();
      while (child.exitCode === null) {
        if (Date.now() - started > 5000) throw new Error('child did not exit');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try {
      const first = prune();
      expect(first).toMatchObject({ removed: [], kept: expect.arrayContaining([names[1]]) });
      expect(existsSync(busy)).toBe(true);
      expect(reasons.filter((line) => line.includes(`prune kept ${names[1]}`))).toEqual([expect.stringContaining(`live pid=${child.pid} cwd`)]);
      child.kill();
      await waitExit();
      const second = prune();
      expect(second.removed).toContain(names[1]);
      expect(existsSync(busy)).toBe(false);
      mkdirSync(busy);
      utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
      const absent = defaultPruneVersions({ current: names[2]!, daemonSha: '111111111', keep: 1 }, root,
        () => ({ status: 1, stdout: '', stderr: 'ps: command not found' }));
      expect(absent).toMatchObject({ removed: [], kept: expect.arrayContaining([names[1]]) });
      expect(existsSync(busy)).toBe(true);
      expect(reasons.filter((line) => line.includes('lsof scope incomplete'))).toEqual([
        expect.stringContaining(`prune kept ${names[1]}`),
      ]);
    } finally {
      if (child.exitCode === null) child.kill();
      observation.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
  test.skipIf(platform() !== 'darwin')('checkout pruning does not let an uninspectable other-UID process block deletion, and says so', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-foreign-'));
    const names = ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333'];
    for (const name of names) mkdirSync(join(root, name));
    const stale = join(root, names[1]!);
    utimesSync(stale, new Date('2020-01-01'), new Date('2020-01-01'));
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    const probed: string[] = [];
    try {
      const outcome = defaultPruneVersions({ current: names[2]!, daemonSha: '111111111', keep: 1 }, root,
        () => ({ status: 0, stdout: `1 ${process.getuid!() + 1}\n${process.pid} ${process.getuid!()}\n`, stderr: '' }),
        (pid) => { probed.push(pid); return pid === '1' ? { status: 1, stdout: '', stderr: 'permission denied' } : { status: 0, stdout: `p${pid}\nfcwd\nn${process.cwd()}\nftxt\nn${process.execPath}\n`, stderr: '' }; });
      expect(outcome.removed).toContain(names[1]);
      expect(existsSync(stale)).toBe(false);
      expect(probed).toEqual([String(process.pid)]);
      expect(reasons).toEqual([expect.stringContaining('1 other-UID process(es) not inspectable')]);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  test.skipIf(platform() !== 'darwin')('checkout pruning holds candidates when ps scope cannot be parsed', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-prune-scope-'));
    for (const name of ['1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333']) mkdirSync(join(root, name));
    const busy = join(root, '1.0.0-222222222222');
    utimesSync(busy, new Date('2020-01-01'), new Date('2020-01-01'));
    const reasons: string[] = [];
    const observation = spyOn(console, 'error').mockImplementation((line: string) => { reasons.push(line); });
    try {
      const outcome = defaultPruneVersions({ current: '1.0.0-333333333333', daemonSha: '111111111', keep: 1 }, root,
        () => ({ status: 0, stdout: `1 0\ninvalid row\n`, stderr: '' }));
      expect(outcome).toMatchObject({ removed: [], kept: expect.arrayContaining(['1.0.0-222222222222']) });
      expect(existsSync(busy)).toBe(true);
      expect(reasons.filter((line) => line.includes('prune kept 1.0.0-222222222222'))).toEqual([expect.stringContaining('lsof scope incomplete')]);
    } finally { observation.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  });

  test('a -dirty daemon sha still protects its version', () => {
    const r = planVersionPrune(list, '1.0.0-666666666666', '333333333-dirty', 1);
    expect(r.kept).toContain('1.0.0-333333333333-dirty');
  });
});

// 🆕 2026-09-24 — 무인 재시작 뒤 건강 확인 · 실패하면 데몬이 돌던 판으로 되돌림.
describe('self-update — verify after restart and roll back', () => {
  const decision = { exitCode: 11, verdict: 'restart', from: '111111111' } as RestartNeededResult;
  const versions = ['1.0.0-111111111111', '1.0.0-abcdef123456', '1.0.0-222222222222'];
  test('rollbackTarget picks the daemon version, never the installed one', () => {
    expect(rollbackTarget(versions, '111111111', '1.0.0-abcdef123456')).toBe('1.0.0-111111111111');
    expect(rollbackTarget(versions, 'abcdef1234', '1.0.0-abcdef123456')).toBeNull();
    expect(rollbackTarget(versions, '', '1.0.0-abcdef123456')).toBeNull();
    expect(versionCommit('1.0.0-111111111111-dirty')).toBe('111111111111');
  });
  test('unhealthy new version → relink current to daemon version, restart again, alert, exit 1', async () => {
    const f = fixture(decision);
    const verifies: boolean[] = [false, true];
    let relinked = '';
    const result = await runSelfUpdate({ restart: true }, {
      ...f.deps,
      listVersions: () => versions,
      relinkCurrent: (v) => { relinked = v; },
      verifyRestart: async () => ({ ok: verifies.shift() ?? false, reason: 'daemonSha 9914 ≠ abcdef' }),
    });
    expect(relinked).toBe('1.0.0-111111111111');
    expect(result).toMatchObject({ exitCode: 1, health: 'rolled-back', rolledBackTo: '1.0.0-111111111111', restarted: true });
    expect(f.calls.filter((c) => c.startsWith('launchctl')).length).toBe(2);
    expect(f.calls.some((c) => c.startsWith('alert'))).toBe(true);
  });
  test('rollback that also fails is reported as rollback-failed', async () => {
    const f = fixture(decision);
    const result = await runSelfUpdate({ restart: true }, { ...f.deps, listVersions: () => versions, relinkCurrent: () => {}, verifyRestart: async () => ({ ok: false, reason: 'x' }) });
    expect(result).toMatchObject({ exitCode: 1, health: 'rollback-failed' });
  });
  test('no rollback target → alert and exit 1 without relinking', async () => {
    const f = fixture({ ...decision, from: 'deadbeef1' } as RestartNeededResult);
    let relinked = false;
    const result = await runSelfUpdate({ restart: true }, { ...f.deps, listVersions: () => versions, relinkCurrent: () => { relinked = true; }, verifyRestart: async () => ({ ok: false }) });
    expect(relinked).toBe(false);
    expect(result).toMatchObject({ exitCode: 1, health: 'no-rollback-target' });
    expect(f.calls.some((c) => c.startsWith('alert'))).toBe(true);
  });
});

describe('self-update — unmeasured health never rolls back', () => {
  test('verify returns unmeasured → no relink, one restart, alert, health=unmeasured', async () => {
    const f = fixture({ exitCode: 11, verdict: 'restart', from: '111111111' } as RestartNeededResult);
    let relinked = false;
    const result = await runSelfUpdate({ restart: true }, { ...f.deps, listVersions: () => ['1.0.0-111111111111'], relinkCurrent: () => { relinked = true; }, verifyRestart: async () => ({ ok: false, unmeasured: true, reason: 'rest url 없음' }) });
    expect(relinked).toBe(false);
    expect(result).toMatchObject({ exitCode: 1, health: 'unmeasured' });
    expect(f.calls.filter((c) => c.startsWith('launchctl')).length).toBe(1);
    expect(f.calls.some((c) => c.startsWith('alert'))).toBe(true);
  });
});

describe('self-update --alert', () => {
  test('a dirty checkout alerts once with --alert, and stays silent without it', async () => {
    const f = fixture(); f.setDirty();
    const r = await runSelfUpdate({ alert: true }, f.deps);
    expect(r.exitCode).toBe(2);
    expect(f.calls.filter((c) => c.startsWith('alert')).length).toBe(1);
    const g = fixture(); g.setDirty();
    await runSelfUpdate({}, g.deps);
    expect(g.calls.some((c) => c.startsWith('alert'))).toBe(false);
  });
  test('a rollback alerts once even with --alert (no double alert)', async () => {
    const f = fixture({ exitCode: 11, verdict: 'restart', from: '111111111' } as RestartNeededResult);
    const verifies = [false, true];
    await runSelfUpdate({ restart: true, alert: true }, { ...f.deps, listVersions: () => ['1.0.0-111111111111'], relinkCurrent: () => {}, verifyRestart: async () => ({ ok: verifies.shift() ?? false }) });
    expect(f.calls.filter((c) => c.startsWith('alert')).length).toBe(1);
  });
  test('success never alerts', async () => {
    const f = fixture();
    await runSelfUpdate({ restart: true, alert: true }, f.deps);
    expect(f.calls.some((c) => c.startsWith('alert'))).toBe(false);
  });
});

describe('self-update — relay (T5 · 2026-09-24)', () => {
  const decision = { exitCode: 0, verdict: 'none' as const, from: 'aaa', to: 'bbb' };
  const gitWith = (paths: string[]) => (_cwd: string, args: string[]) => (
    args[0] === 'diff' ? { status: 0, stdout: paths.map((p) => `${p}\0`).join(''), stderr: '' } : { status: 1, stdout: '', stderr: 'unexpected' }
  );
  const relayFiles = () => ['scripts/openai-relay-server.ts', 'src/relay/core.ts'];

  test('restarts only the relay when a relay file changed, even if the nexus verdict is none', () => {
    const calls: string[] = [];
    const out = updateRelay(decision, '/co', true, { relayFiles, os: 'darwin', uid: 501 }, gitWith(['src/relay/core.ts', 'docs/x.md']),
      (command, args) => { calls.push(`${command} ${args.join(' ')}`); return { status: 0, stderr: '' }; });
    expect(out).toMatchObject({ verdict: 'restarted', paths: ['src/relay/core.ts'] });
    expect(calls).toEqual(['launchctl kickstart -k gui/501/com.elanous.openai-relay']);
  });

  test('does nothing when no relay file changed, without --restart, or when the daemon commit is unknown', () => {
    const calls: string[] = [];
    const run = () => { calls.push('run'); return { status: 0, stderr: '' }; };
    expect(updateRelay(decision, '/co', true, { relayFiles, os: 'darwin', uid: 501 }, gitWith(['docs/x.md']), run).verdict).toBe('unchanged');
    expect(updateRelay(decision, '/co', false, { relayFiles, os: 'darwin', uid: 501 }, gitWith(['src/relay/core.ts']), run).verdict).toBe('skipped');
    expect(updateRelay({ exitCode: 2 }, '/co', true, { relayFiles, os: 'darwin', uid: 501 }, gitWith(['src/relay/core.ts']), run).verdict).toBe('unknown');
    expect(calls).toEqual([]);
  });

  test('a failed relay restart is reported as failed, not folded into success', () => {
    const out = updateRelay(decision, '/co', true, { relayFiles, os: 'darwin', uid: 501 }, gitWith(['scripts/openai-relay-server.ts']),
      () => ({ status: 1, stderr: 'no such service' }));
    expect(out).toMatchObject({ verdict: 'failed' });
    expect(out.reason).toContain('no such service');
  });

  test('relay import closure follows relative imports from the real entry file', () => {
    const files = relayImportClosure(checkout);
    expect(files).toContain('scripts/openai-relay-server.ts');
    expect(files.length).toBeGreaterThan(1);
  });
});

import { readRailRows, projectRail } from '../kit/stage-ledger/rail.js';
import { runUpdateThroughRailLedger } from './self-update.js';
import { debug } from '../debug/log.js';
import { formatUpdateNotice, proveDevOverRelease, DEV_OVER_RELEASE_ENV } from './self-update.js';
describe('self-update --dev and --rollback (temp install root only)', () => {
  const sha12 = sha.slice(0, 12);
  function devRoot() {
    const root = mkdtempSync(join(tmpdir(), 'elanous-dev-install-'));
    mkdirSync(join(root, 'versions', '0.2.15-aaaaaaaaaaaa', 'node_modules', 'elanous', 'bin'), { recursive: true });
    writeFileSync(join(root, 'versions', '0.2.15-aaaaaaaaaaaa', 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
    symlinkSync(join('versions', '0.2.15-aaaaaaaaaaaa'), join(root, 'current'), 'dir');
    writeFileSync(join(root, 'install.json'), JSON.stringify({
      version: '0.2.15', versionDir: 'versions/0.2.15-aaaaaaaaaaaa', source: checkout, installedAt: '2026-10-01T00:00:00.000Z', commit: 'aaaaaaaaaaaa',
    }));
    return root;
  }
  // The fake installer behaves like scripts/install.sh: lays down versions/<ver>-<sha12> (with or without content), moves current, writes install.json.
  const devDeps = (root: string, opts: { empty?: boolean; failAfterRelink?: boolean; installerArgs?: string[][]; pwaOut?: boolean; packagePwa?: 'real' | 'none' | 'dangling'; buildFails?: boolean; markerCommit?: string; calls?: string[][] } = {}): SelfUpdateDeps => ({
    ...fixture().deps,
    installRoot: root,
    packageVersion: () => '0.2.16-dev.0',
    allowLiveRestart: false,
    run: (cmd, args, cwd) => {
      opts.calls?.push([cmd, ...args]);
      if (cmd === 'bun' && args[0] === 'bin/elanous.mjs' && args[1] === 'nexus' && args[2] === 'build') {
        if (!opts.buildFails && opts.pwaOut !== false) {
          const builtOut = join(cwd, 'apps/pwa/out');
          mkdirSync(builtOut, { recursive: true });
          // Never overwrite a developer's real checkout build: a present out without a
          // marker is now rebuilt (PWA-RUNTIME-LEAN), and this fake must stay harmless.
          if (!existsSync(join(builtOut, 'index.html'))) writeFileSync(join(builtOut, 'index.html'), '<html>built</html>');
          if (opts.markerCommit) writeFileSync(join(builtOut, 'elanous-pwa-build.json'), JSON.stringify({ commit: opts.markerCommit }));
        }
        return { status: opts.buildFails ? 1 : 0, stderr: opts.buildFails ? 'nexus build failed' : '' };
      }
      if (cmd !== 'bash') return { status: 0, stderr: '' };
      opts.installerArgs?.push(args);
      const name = `0.2.16-dev.0-${sha12}`;
      mkdirSync(join(root, 'versions', name, 'node_modules', 'elanous', 'bin'), { recursive: true });
      if (!opts.empty) writeFileSync(join(root, 'versions', name, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
      // The package's PWA: a real out (default, as install.sh packs it), none, or the gcp1 12-03 shape —
      // an out symlink to a generation that was never copied into the version.
      const newPwa = join(root, 'versions', name, 'node_modules', 'elanous', 'apps', 'pwa');
      if ((opts.packagePwa ?? 'real') === 'real') {
        mkdirSync(join(newPwa, 'out'), { recursive: true });
        writeFileSync(join(newPwa, 'out', 'index.html'), '<html>packaged</html>');
      } else if (opts.packagePwa === 'dangling') {
        mkdirSync(newPwa, { recursive: true });
        symlinkSync(join('.pwa-generations', 'generation-1764741600000-4242'), join(newPwa, 'out'), 'dir');
      }
      removeSymlink(join(root, 'current'));
      symlinkSync(join('versions', name), join(root, 'current'), 'dir');
      // install.sh moves current first (ln -sfn) and can fail afterwards, before writing install.json.
      if (opts.failAfterRelink) return { status: 1, stderr: `Installer started\n${'Progress output\n'.repeat(500)}Bootstrap failed: config directory is not a directory\n` };
      writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.2.16-dev.0', versionDir: `versions/${name}`, source: checkout, installedAt: '2026-10-06T00:00:00.000Z', commit: sha12 }));
      return { status: 0, stderr: '' };
    },
  });

  test('rail restarts the installed Telegram runner after a successful dev install', async () => {
    const root = devRoot();
    const calls: string[][] = [];
    let now = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
        ...devDeps(root, { calls }), os: 'linux', telegramRunnerInstalled: () => true,
        suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {}, restartEdgeRail: async () => true,
        railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
          request: async () => Response.json({ ok: true, daemonSha: 'ABCDEF123', nexusVersion: '0.2.16-dev.0' }) },
        railSeams: { stateRoot: root, host: 'host-a', incident: () => {} },
      });
      expect(result.exitCode).toBe(0);
      expect(calls.filter(c => c.join(' ') === 'systemctl --user restart elanous-telegram.service')).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('rail rejects a stale or unreadable Nexus version after restart', async () => {
    for (const nexusVersion of ['0.2.15', '', 'unknown', undefined]) {
      const root = devRoot();
      const incidents: string[] = [];
      let now = 0;
      try {
        const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
          ...devDeps(root), suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
          restartEdgeRail: async () => true,
          railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
            request: async () => Response.json({ ok: true, daemonSha: 'abcdef123', nexusVersion }) },
          railSeams: { stateRoot: root, host: 'host-a', incident: row => incidents.push(row.key) },
        });
        expect(result.exitCode).toBe(1);
        expect(result.installedProductVersion).toBe('0.2.16-dev.0');
        expect(result.nexusStatusVersion).toBe(nexusVersion === '0.2.15' ? '0.2.15' : null);
        expect(incidents).toEqual(['rail-service-stale:host-a:abcdef123456abcdef123456abcdef123456abcd']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('rail result row records installed and Nexus versions on match and mismatch', async () => {
    for (const nexusVersion of ['0.2.16-dev.0', '0.2.15']) {
      const root = devRoot();
      const incidents: string[] = [];
      let now = 0;
      try {
        const ledger = { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null },
          incident: (row: { key: string }) => { incidents.push(row.key); } };
        const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
          cliRoot: checkout, ledger, checkout: { ...devDeps(root), suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
            restartEdgeRail: async () => true,
            railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
              request: async () => Response.json({ ok: true, daemonSha: 'abcdef123', nexusVersion }) } },
        });
        const row = projectRail(readRailRows(root)).last;
        expect(result.exitCode).toBe(nexusVersion === '0.2.15' ? 1 : 0);
        expect(row?.rc).toBe(nexusVersion === '0.2.15' ? 1 : 0);
        expect(row?.detail).toContain(`installed=0.2.16-dev.0 nexus=${nexusVersion}`);
        expect(incidents.length).toBe(nexusVersion === '0.2.15' ? 1 : 0);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('rail accepts the boot SHA after a transient failure and keeps the new install', async () => {
    const root = devRoot();
    const owners: string[] = [];
    const urls: string[] = [];
    let now = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
        ...devDeps(root), suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
        restartEdgeRail: async () => true,
        railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
          request: async url => {
            urls.push(url);
            return now ? Response.json({ ok: true, daemonSha: 'ABCDEF123', nexusVersion: '0.2.16-dev.0' }) : Response.json({ ok: true, daemonSha: 'abcdef1234' });
          } },
        railSeams: { stateRoot: root, host: 'host-a', incident: row => owners.push(row.owner) },
      });
      expect(result).toMatchObject({ exitCode: 0, health: 'ok', restarted: true });
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.16-dev.0-abcdef123456');
      expect(urls).toEqual(['http://host-a/v1/health', 'http://host-a/v1/health']);
      expect(owners).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('rail dev restart rolls back a silent daemon and raises one guardian incident', async () => {
    const root = devRoot();
    const owners: string[] = [];
    const boots: string[] = [];
    const cards: string[] = [];
    let now = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
        ...devDeps(root), alert: text => cards.push(text),
        // SERVER-BUN-PIN: the pinned Bun is in place before the first start, and the old one is back before the old build starts.
        serverBun: () => { boots.push('bun moved'); return { outcome: 'moved', said: 'server bun: 1 → 2', undo: () => { boots.push('bun back'); return true; } }; },
        restartEdgeRail: async () => { boots.push(readLinkTarget(join(root, 'current'))); return true; },
        railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => undefined,
          request: async () => { throw new Error('silent'); } },
        railSeams: { stateRoot: root, host: 'host-a', incident: row => owners.push(row.owner) },
      });
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(boots).toEqual(['bun moved', `versions/0.2.16-dev.0-${sha12}`, 'bun back', 'versions/0.2.15-aaaaaaaaaaaa']);
      expect(owners).toEqual(['GUARDIAN']);
      expect(result.exitCode).toBe(1);
      expect(result.health).toBe('rollback-failed');
      expect(cards).toHaveLength(1);
      expect(cards[0]).toContain('both failed');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // RAIL-BOOT-NO-NEXUS-HOST (12-17): a hand host without the nexus service definition keeps the new install — no restart, no
  // probe, no rollback — and says so (restarted false · health unmeasured). A hosted one still runs the probe and its rollback.
  test('rail dev restart on a host without the nexus service keeps the new install and reports the skipped boot honestly', async () => {
    const root = devRoot();
    const owners: string[] = [];
    let restarts = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
        ...devDeps(root), suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
        railNexusHosted: () => false,
        restartEdgeRail: async () => { restarts++; return false; },
        railProbe: { now: () => 0, sleep: async () => {}, endpoint: () => undefined, request: async () => { throw new Error('must not probe'); } },
        railSeams: { stateRoot: root, host: 'hand-a', incident: row => owners.push(row.owner) },
      });
      expect(result).toMatchObject({ exitCode: 0, restarted: false, health: 'unmeasured' });
      expect(result.reason).toContain('rail boot skipped: nexus not hosted');
      expect(readLinkTarget(join(root, 'current'))).toBe(`versions/0.2.16-dev.0-${sha12}`);
      expect(restarts).toBe(0);
      expect(owners).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('nexus service definition: only ENOENT is «not hosted» — any other stat error keeps the probe (fail-closed)', () => {
    const err = (code: string) => () => { throw Object.assign(new Error(code), { code }); };
    expect(serviceDefinitionPresent('/x/com.elanous.nexus.plist', () => ({}))).toBe(true);
    expect(serviceDefinitionPresent('/x/com.elanous.nexus.plist', err('ENOENT'))).toBe(false);
    expect(serviceDefinitionPresent('/x/com.elanous.nexus.plist', err('EACCES'))).toBe(true);
  });

  test('rail dev restart on a host whose nexus definition exists still probes and rolls back a dead daemon', async () => {
    const root = devRoot();
    const owners: string[] = [];
    let restarts = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: checkout, skipPwaBuild: true }, {
        ...devDeps(root), alert() {},
        railNexusHosted: () => true,
        restartEdgeRail: async () => { restarts++; return false; },
        railProbe: { now: () => 0, sleep: async () => {}, endpoint: () => undefined, request: async () => { throw new Error('dead'); } },
        railSeams: { stateRoot: root, host: 'hq-a', incident: row => owners.push(row.owner) },
      });
      expect(result.exitCode).toBe(1);
      expect(restarts).toBe(2);
      expect(owners).toEqual(['GUARDIAN']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a successful install kicks the docs index catch-up once (non-blocking); a failed install does not', async () => {
    const root = devRoot();
    const failedRoot = devRoot();
    const kicked: string[] = [];
    try {
      // The kick's spawn start is awaited before the update returns (the CLI exits right after).
      const ok = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, { ...devDeps(root), kickDocsIndex: async (prefix) => { await new Promise((r) => setTimeout(r, 20)); kicked.push(prefix); } });
      expect(ok.exitCode).toBe(0);
      expect(kicked).toEqual([root]);
      const failed = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, { ...devDeps(failedRoot, { empty: true, failAfterRelink: true }), kickDocsIndex: (prefix) => { kicked.push(prefix); } });
      expect(failed.exitCode).not.toBe(0);
      expect(kicked).toEqual([root]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(failedRoot, { recursive: true, force: true });
    }
  });

  test('--dev installs versions/<ver>-dev.<sha12>, moves current, and keeps channel=dev plus previous', async () => {
    const root = devRoot();
    const installerArgs: string[][] = [];
    try {
      const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root, { installerArgs }));
      expect(installerArgs).toEqual([[join(checkout, 'scripts/install.sh'), '--no-modify-path', '--yes', '--prefix', root]]);
      expect(result).toMatchObject({ exitCode: 0, channel: 'dev', current: `versions/0.2.16-dev.0-${sha12}`, previous: 'versions/0.2.15-aaaaaaaaaaaa', restarted: false });
      expect(readLinkTarget(join(root, 'current'))).toBe(`versions/0.2.16-dev.0-${sha12}`);
      expect(lstatSync(join(root, 'versions', `0.2.16-dev.0-${sha12}`, 'node_modules', 'elanous', 'bin', 'elanous.mjs')).isFile()).toBe(true);
      const record = JSON.parse(readFileSync(join(root, 'install.json'), 'utf8')) as { channel?: string; previous?: string; versionDir?: string; commit?: string };
      expect(record).toMatchObject({ channel: 'dev', previous: 'versions/0.2.15-aaaaaaaaaaaa', versionDir: `versions/0.2.16-dev.0-${sha12}`, commit: sha12 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // SELF-UPDATE-DEV-OVER-RELEASE (mbpo 12-06): release 0.2.16 installed, dev 0.2.16-dev.0 past it → the installer gets the proof env.
  const releaseRoot = (commit: string) => {
    const root = devRoot();
    writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.2.16', versionDir: 'versions/0.2.15-aaaaaaaaaaaa', source: 'https://example.invalid/elanous.tgz', channel: 'official', commit }));
    return root;
  };
  const withEnvCapture = (deps: SelfUpdateDeps, envs: Array<Record<string, string> | undefined>, gitAnswers: (args: string[]) => { status: number; stdout: string } | undefined): SelfUpdateDeps => ({
    ...deps,
    run: (cmd, args, cwd, options) => { if (cmd === 'bash') envs.push(options?.env); return deps.run!(cmd, args, cwd, options); },
    git: (cwd, args) => gitAnswers(args) ? { ...gitAnswers(args)!, stderr: '' } : deps.git!(cwd, args),
  });

  test('a dev build whose commit descends from the installed release gets the proof env (no --allow-downgrade needed)', async () => {
    const releaseCommit = 'b'.repeat(40);
    const root = releaseRoot(releaseCommit);
    const envs: Array<Record<string, string> | undefined> = [];
    try {
      const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, withEnvCapture(devDeps(root), envs, (args) =>
        args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === releaseCommit && args[3] === 'HEAD' ? { status: 0, stdout: '' } : undefined));
      expect(result.exitCode, result.reason).toBe(0);
      expect(envs).toEqual([{ ELANOUS_DEV_STAGE: expect.any(String), [DEV_OVER_RELEASE_ENV]: '0.2.16' }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a dev build NOT past the installed release gets no proof env — the installer refusal stands', async () => {
    const root = releaseRoot('c'.repeat(40));
    const envs: Array<Record<string, string> | undefined> = [];
    try {
      await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, withEnvCapture(devDeps(root), envs, (args) => {
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[3] === 'HEAD') return { status: 1, stdout: '' };
        if (args[0] === 'rev-parse' && args.includes('refs/tags/v0.2.16^{commit}')) return { status: 0, stdout: `${'d'.repeat(40)}\n` };
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === 'HEAD') return { status: 0, stdout: '' }; // HEAD before the release
        return undefined;
      }));
      expect(envs).toEqual([{ ELANOUS_DEV_STAGE: expect.any(String) }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // LATENT-UPDATE-PWA (gcp1 12-03 06:08Z): --skip-pwa-build left versions/<new>/…/apps/pwa/out as a symlink to a
  // generation that was never copied in — nexus --headless refused («setup incomplete: PWA build») and crash-looped.
  const seedPreviousGeneration = (root: string): string => {
    const pwa = join(root, 'versions', '0.2.15-aaaaaaaaaaaa', 'node_modules', 'elanous', 'apps', 'pwa');
    const generation = join(pwa, '.pwa-generations', 'generation-1764700000000-1');
    mkdirSync(join(generation, '_next'), { recursive: true });
    writeFileSync(join(generation, 'index.html'), '<html>previous generation</html>');
    writeFileSync(join(generation, '_next', 'app.js'), 'previous asset');
    symlinkSync(join('.pwa-generations', 'generation-1764700000000-1'), join(pwa, 'out'), 'dir');
    return pwa;
  };

  test('--dev --skip-pwa-build carries the previous generation into the new version instead of a dangling out', async () => {
    for (const packagePwa of ['dangling', 'none'] as const) {
      const root = devRoot();
      try {
        const previousPwa = seedPreviousGeneration(root);
        const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root, { packagePwa }));
        expect(result.exitCode).toBe(0);
        expect(result.reason).toContain('pwa 이월 ← 0.2.15-aaaaaaaaaaaa');
        expect(readLinkTarget(join(root, 'current'))).toBe(`versions/0.2.16-dev.0-${sha12}`);
        const newPwa = join(root, 'versions', `0.2.16-dev.0-${sha12}`, 'node_modules', 'elanous', 'apps', 'pwa');
        expect(readLinkTarget(join(newPwa, 'out'))).toBe('.pwa-generations/generation-1764700000000-1');
        expect(lstatSync(join(newPwa, '.pwa-generations', 'generation-1764700000000-1')).isDirectory()).toBe(true);
        expect(readFileSync(join(newPwa, 'out', 'index.html'), 'utf8')).toBe('<html>previous generation</html>');
        expect(readFileSync(join(newPwa, 'out', '_next', 'app.js'), 'utf8')).toBe('previous asset');
        // A real copy inside the new version: pruning the previous version must not break it.
        rmSync(join(root, 'versions', '0.2.15-aaaaaaaaaaaa'), { recursive: true, force: true });
        expect(existsSync(previousPwa)).toBe(false);
        expect(readFileSync(join(newPwa, 'out', 'index.html'), 'utf8')).toBe('<html>previous generation</html>');
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  });

  test('--dev --skip-pwa-build with nothing to carry refuses the switch and leaves no dangling out', async () => {
    const root = devRoot();
    try {
      const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root, { packagePwa: 'dangling' }));
      expect(result.exitCode).toBe(1);
      expect(result.reason).toContain('PWA 없음');
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({ versionDir: 'versions/0.2.15-aaaaaaaaaaaa', commit: 'aaaaaaaaaaaa' });
      const newOut = join(root, 'versions', `0.2.16-dev.0-${sha12}`, 'node_modules', 'elanous', 'apps', 'pwa', 'out');
      expect(() => lstatSync(newOut)).toThrow();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('ensureDevInstallPwa without carry removes a dangling out and reports missing; a packaged out stays as it is', async () => {
    const { ensureDevInstallPwa } = await import('./self-update.js');
    const root = devRoot();
    try {
      seedPreviousGeneration(root);
      const pwa = join(root, 'versions', '0.2.16-dev.0-bbbbbbbbbbbb', 'node_modules', 'elanous', 'apps', 'pwa');
      mkdirSync(pwa, { recursive: true });
      symlinkSync(join('.pwa-generations', 'generation-1764741600000-4242'), join(pwa, 'out'), 'dir');
      expect(ensureDevInstallPwa(root, '0.2.16-dev.0-bbbbbbbbbbbb', '0.2.15-aaaaaaaaaaaa', false)).toEqual({ kind: 'missing', reason: 'new version has no PWA build (apps/pwa/out/index.html)' });
      expect(() => lstatSync(join(pwa, 'out'))).toThrow();
      mkdirSync(join(pwa, 'out'));
      writeFileSync(join(pwa, 'out', 'index.html'), '<html>packaged</html>');
      expect(ensureDevInstallPwa(root, '0.2.16-dev.0-bbbbbbbbbbbb', '0.2.15-aaaaaaaaaaaa', true)).toEqual({ kind: 'present' });
      expect(readFileSync(join(pwa, 'out', 'index.html'), 'utf8')).toBe('<html>packaged</html>');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('--dev refuses an empty install: current and install.json stay on the previous version (10-06 05:30 incident)', async () => {
    const root = devRoot();
    try {
      const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root, { empty: true }));
      expect(result.exitCode).toBe(1);
      expect(result.reason).toContain('빈 판');
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({ versionDir: 'versions/0.2.15-aaaaaaaaaaaa', commit: 'aaaaaaaaaaaa' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('--dev restores current and install.json when the installer moves current and then fails (rc≠0)', async () => {
    const root = devRoot();
    try {
      const result = await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root, { empty: true, failAfterRelink: true }));
      expect(result.exitCode).toBe(1);
      expect(result.reason).toContain('Installer failed (exit code 1)');
      expect(result.reason).toContain('Bootstrap failed: config directory is not a directory');
      expect(result.reason).not.toContain('Installer started');
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({ versionDir: 'versions/0.2.15-aaaaaaaaaaaa', commit: 'aaaaaaaaaaaa' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('current is never relinked to a version directory without its entry file', async () => {
    const root = devRoot();
    try {
      mkdirSync(join(root, 'versions', '0.2.16-bbbbbbbbbbbb'), { recursive: true });
      expect(() => relinkInstallCurrent(root, '0.2.16-bbbbbbbbbbbb')).toThrow('빈 판');
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('win32 relink cleans only stale PID links and preserves active swap slots', () => {
    const root = devRoot();
    try {
      const version = '0.2.15-aaaaaaaaaaaa';
      const dead = process.pid + 1;
      const live = process.pid + 2;
      const stale = [`.current-prev-${dead}`, `.current-dev-${dead}`, `.current-${dead}`, `.current-rollback-${dead}`];
      const keep = [`.current-prev-${process.pid}`, `.current-dev-${process.pid}`, `.current-prev-${live}`, '.current-prev-x'];
      for (const name of [...stale, ...keep]) symlinkSync(join(root, 'versions', version), join(root, name), 'junction');
      mkdirSync(join(root, `.current-prev-${dead + 2}`));
      writeFileSync(join(root, `.current-dev-${dead + 2}`), 'keep');
      relinkInstallCurrent(root, version, 'win32', { isPidAlive: pid => pid === live });
      expect(readdirSync(root).filter(name => stale.includes(name))).toEqual([]);
      for (const name of keep) expect(lstatSync(join(root, name)).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(root, `.current-prev-${dead + 2}`)).isDirectory()).toBe(true);
      expect(readFileSync(join(root, `.current-dev-${dead + 2}`), 'utf8')).toBe('keep');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('win32 seam: relinkInstallCurrent swaps existing current without leaving temp links and normalizes Windows link targets', () => {
    const root = devRoot();
    try {
      const next = '0.2.16-bbbbbbbbbbbb';
      mkdirSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
      relinkInstallCurrent(root, next, 'win32');
      expect(readLinkTarget(join(root, 'current'))).toBe(`versions/${next}`);
      expect(readdirSync(root).filter((name) => name.startsWith('.current-'))).toEqual([]);
      expect(normalizeInstallLinkTarget('versions\\0.2.15-aaaaaaaaaaaa', 'C:\\Users\\demo\\elanous\\current', 'win32')).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(normalizeInstallLinkTarget('C:\\Users\\demo\\elanous\\versions\\0.2.15-aaaaaaaaaaaa\\', 'C:\\Users\\demo\\elanous\\current', 'win32')).toBe('versions/0.2.15-aaaaaaaaaaaa');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r2-review 1a: win32 relinkInstallCurrent refuses when current is a real directory with files and leaves zero temp/backup entries', () => {
    const root = devRoot();
    try {
      const next = '0.2.16-bbbbbbbbbbbb';
      mkdirSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
      const current = join(root, 'current');
      removeSymlink(current);
      mkdirSync(current, { recursive: true });
      writeFileSync(join(current, 'keep.txt'), 'preserve-user-data');
      const installBefore = readFileSync(join(root, 'install.json'), 'utf8');

      expect(() => relinkInstallCurrent(root, next, 'win32')).toThrow(/링크가 아니다|not a symbolic link/i);
      expect(lstatSync(current).isDirectory()).toBe(true);
      expect(lstatSync(current).isSymbolicLink()).toBe(false);
      expect(readFileSync(join(current, 'keep.txt'), 'utf8')).toBe('preserve-user-data');
      expect(readFileSync(join(root, 'install.json'), 'utf8')).toBe(installBefore);
      expect(readdirSync(root).filter((name) => name.startsWith('.current-'))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r2-review 1b: win32 relinkInstallCurrent cleans tmp and preserves current when backup or swap rename fails', () => {
    const root = devRoot();
    try {
      const next = '0.2.16-bbbbbbbbbbbb';
      mkdirSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
      const current = join(root, 'current');

      // Case 1: rename(current, backup) fails with EBUSY
      expect(() => relinkInstallCurrent(root, next, 'win32', {
        renameSync: ((from: string, to: string) => {
          if (from === current && to.includes('.current-prev-')) {
            const err = new Error('EBUSY: resource busy') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          throw new Error(`unexpected rename ${from} -> ${to}`);
        }) as typeof renameSync,
      })).toThrow(/EBUSY/);
      expect(readLinkTarget(current)).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(readdirSync(root).filter((name) => name.startsWith('.current-'))).toEqual([]);

      // Case 2: rename(current, backup) succeeds, rename(tmp, current) fails with EBUSY -> backup restored, tmp cleaned
      expect(() => relinkInstallCurrent(root, next, 'win32', {
        renameSync: ((from: string, to: string) => {
          if (from.includes('.current-dev-') && to === current) {
            const err = new Error('EBUSY: swap busy') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          renameSync(from, to);
        }) as typeof renameSync,
      })).toThrow(/EBUSY/);
      expect(readLinkTarget(current)).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(readdirSync(root).filter((name) => name.startsWith('.current-'))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r2-review 1c: win32 relinkInstallCurrent handles junction fallback creation and link-only backup removal', () => {
    const root = devRoot();
    try {
      const next = '0.2.16-bbbbbbbbbbbb';
      mkdirSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(root, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
      writeFileSync(join(root, 'versions', '0.2.15-aaaaaaaaaaaa', 'sentinel.txt'), 'old-version-files');

      const symlinkCalls: Array<{ target: string; type: string | undefined }> = [];
      let rmdirBackupCalled = false;
      relinkInstallCurrent(root, next, 'win32', {
        symlinkSync: ((target: string, path: string, type?: string) => {
          symlinkCalls.push({ target, type });
          if (type === 'dir') {
            const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
            err.code = 'EPERM';
            throw err;
          }
          // Simulate Windows junction creation on POSIX host with a real dir symlink to the version dir
          symlinkSync(join(root, 'versions', next), path, 'dir');
        }) as typeof symlinkSync,
        unlinkSync: ((path: string) => {
          if (path.includes('.current-prev-')) {
            const err = new Error('EPERM: directory junction requires rmdir') as NodeJS.ErrnoException;
            err.code = 'EPERM';
            throw err;
          }
          unlinkSync(path);
        }) as typeof unlinkSync,
        rmdirSync: ((path: string) => {
          if (path.includes('.current-prev-')) rmdirBackupCalled = true;
          unlinkSync(path);
        }) as typeof rmdirSync,
      });
      expect(symlinkCalls.map((c) => c.type)).toEqual(['dir', 'junction']);
      expect(symlinkCalls[1]?.target).toContain(`versions\\${next}`);
      expect(rmdirBackupCalled).toBe(true);
      expect(normalizeInstallLinkTarget(readlinkSync(join(root, 'current')), join(root, 'current'), 'win32')).toBe(`versions/${next}`);
      expect(readFileSync(join(root, 'versions', '0.2.15-aaaaaaaaaaaa', 'sentinel.txt'), 'utf8')).toBe('old-version-files');
      expect(readdirSync(root).filter((name) => name.startsWith('.current-'))).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r2-review 2: normalizeInstallLinkTarget strips Windows \\\\?\\ and \\??\\ junction prefixes', () => {
    const linkPath = 'C:\\Users\\demo\\AppData\\Local\\elanous\\current';
    expect(normalizeInstallLinkTarget('\\\\?\\C:\\Users\\demo\\AppData\\Local\\elanous\\versions\\0.2.15-aaaaaaaaaaaa\\', linkPath, 'win32'))
      .toBe('versions/0.2.15-aaaaaaaaaaaa');
    expect(normalizeInstallLinkTarget('\\??\\C:\\Users\\demo\\AppData\\Local\\elanous\\versions\\0.2.15-aaaaaaaaaaaa', linkPath, 'win32'))
      .toBe('versions/0.2.15-aaaaaaaaaaaa');
    expect(normalizeInstallLinkTarget('\\\\?\\C:\\Users\\demo\\AppData\\Local\\elanous\\versions\\0.2.15-aaaaaaaaaaaa', '\\\\?\\C:\\Users\\demo\\AppData\\Local\\elanous\\current', 'win32'))
      .toBe('versions/0.2.15-aaaaaaaaaaaa');
    // POSIX invariant
    expect(normalizeInstallLinkTarget('\\\\?\\C:\\Users\\demo\\versions\\0.2.15-aaaaaaaaaaaa', '/tmp/elanous/current', 'darwin'))
      .toBe('\\\\?\\C:\\Users\\demo\\versions\\0.2.15-aaaaaaaaaaaa');
  });

  test('r2-review 3: createInstallDirSymlink junction fallback rejects targets escaping install versions prefix via ..\\..', () => {
    const calls: Array<{ target: string; type: string | undefined }> = [];
    const fsOps = {
      symlinkSync: ((target: string, _path: string, type?: string) => {
        calls.push({ target, type });
        if (type === 'dir') {
          const err = new Error('EPERM') as NodeJS.ErrnoException;
          err.code = 'EPERM';
          throw err;
        }
      }) as typeof symlinkSync,
    };
    const versionsRoot = 'C:\\Users\\demo\\AppData\\Local\\elanous\\versions';
    const linkPath = 'C:\\Users\\demo\\AppData\\Local\\elanous\\.current-dev-1';
    expect(() => createInstallDirSymlink(
      'versions\\..\\..\\outside',
      linkPath,
      'C:\\Users\\demo\\AppData\\Local\\elanous\\versions\\..\\..\\outside',
      'win32',
      { allowedRoot: versionsRoot, fsOps },
    )).toThrow(/versions|밖|outside/i);
    expect(calls).toEqual([]);
  });

  test('r2-review 4: rollbackDevInstall and runSelfUpdate({ rollback: true }) catch EBUSY relink errors and return ok:false without unhandled throws', async () => {
    const root = devRoot();
    try {
      await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root));
      const installBefore = readFileSync(join(root, 'install.json'), 'utf8');
      const ebusyRelink = () => {
        const err = new Error('EBUSY: current link locked') as NodeJS.ErrnoException;
        err.code = 'EBUSY';
        throw err;
      };
      const direct = rollbackDevInstall({ installRoot: root, relinkCurrent: ebusyRelink });
      expect(direct.ok).toBe(false);
      if (!direct.ok) expect(direct.reason).toContain('EBUSY');
      expect(readFileSync(join(root, 'install.json'), 'utf8')).toBe(installBefore);

      const viaRun = await runSelfUpdate({ rollback: true }, { ...devDeps(root), relinkCurrent: ebusyRelink });
      expect(viaRun.exitCode).toBe(2);
      expect(viaRun.reason).toContain('EBUSY');
      expect(readFileSync(join(root, 'install.json'), 'utf8')).toBe(installBefore);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r3b-realwin 1: rollback ignores fake deps.os and uses actual platform relink inside installRoot without touching real home install', async () => {
    const root = devRoot();
    const realRoot = defaultInstallRoot();
    const realCurrentPath = join(realRoot, 'current');
    const realInstallJsonPath = join(realRoot, 'install.json');
    const realCurrentBefore = (() => {
      try { return lstatSync(realCurrentPath).isSymbolicLink() ? readlinkSync(realCurrentPath) : 'non-symlink'; }
      catch { return null; }
    })();
    const realInstallJsonBefore = existsSync(realInstallJsonPath) ? readFileSync(realInstallJsonPath, 'utf8') : null;
    try {
      await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root));
      const fakeOs: NodeJS.Platform = platform() === 'win32' ? 'darwin' : 'win32';
      const posixBackupSentinel = join(root, `.current-prev-${process.pid}`);
      if (platform() !== 'win32') {
        // POSIX relink never touches .current-prev-<pid>; win32 relink calls removeInstallSymlink(backup) and throws on a regular file.
        writeFileSync(posixBackupSentinel, 'posix-must-not-run-win32-branch');
      }
      const back = await runSelfUpdate({ rollback: true }, { ...devDeps(root), os: fakeOs });
      expect(back.exitCode, back.reason).toBe(0);
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({
        version: '0.2.15',
        commit: 'aaaaaaaaaaaa',
        versionDir: 'versions/0.2.15-aaaaaaaaaaaa',
      });
      if (platform() !== 'win32') {
        expect(readFileSync(posixBackupSentinel, 'utf8')).toBe('posix-must-not-run-win32-branch');
      }
      const realCurrentAfter = (() => {
        try { return lstatSync(realCurrentPath).isSymbolicLink() ? readlinkSync(realCurrentPath) : 'non-symlink'; }
        catch { return null; }
      })();
      const realInstallJsonAfter = existsSync(realInstallJsonPath) ? readFileSync(realInstallJsonPath, 'utf8') : null;
      expect(realCurrentAfter).toBe(realCurrentBefore);
      expect(realInstallJsonAfter).toBe(realInstallJsonBefore);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('r3b-realwin 2a: win32 relinkInstallCurrent isolates EBUSY backup cleanup after swap so rollback updates install.json and logs leftover backup', async () => {
    const root = devRoot();
    const original = debug.log.bind(debug);
    const cleanupLogs: Array<Record<string, unknown>> = [];
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'self-update' && event === 'relink-backup-cleanup-failed') cleanupLogs.push({ ...(data ?? {}) });
      return undefined;
    }) as typeof debug.log;
    try {
      await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root));
      const rolled = rollbackDevInstall({
        installRoot: root,
        relinkCurrent: (name) => relinkInstallCurrent(root, name, 'win32', {
          unlinkSync: ((p: string) => {
            if (p.includes('.current-prev-')) {
              const err = new Error('EBUSY: backup link locked') as NodeJS.ErrnoException;
              err.code = 'EBUSY';
              throw err;
            }
            unlinkSync(p);
          }) as typeof unlinkSync,
        }),
      });
      expect(rolled.ok).toBe(true);
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({
        version: '0.2.15',
        commit: 'aaaaaaaaaaaa',
        versionDir: 'versions/0.2.15-aaaaaaaaaaaa',
      });
      expect(cleanupLogs).toHaveLength(1);
      expect(cleanupLogs[0]?.code).toBe('EBUSY');
      expect(String(cleanupLogs[0]?.backup)).toContain('.current-prev-');
      expect(readdirSync(root).some((name) => name.startsWith('.current-prev-'))).toBe(true);
    } finally {
      debug.log = original;
      rmSync(root, { recursive: true, force: true });
    }
  });

  for (const fault of ['relink', 'install.json', 'none'] as const) {
    test(`r4-restore: installer fails after publishing both files, restore fault = ${fault}`, () => {
      const root = devRoot();
      const recordPath = join(root, 'install.json');
      const prior = JSON.parse(readFileSync(recordPath, 'utf8'));
      const next = { versionDir: 'versions/0.2.16-bbbbbbbbbbbb', commit: 'bbbbbbbbbbbb' };
      const logs: string[] = [];
      const original = debug.log;
      debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
        if (category === 'self-update' && event === 'dev-install-refused') logs.push(String(data?.why));
      }) as typeof debug.log;
      try {
        let message = '';
        try {
          installDevBuild(checkout, sha, {
            installRoot: root,
            runInstaller: () => {
              mkdirSync(join(root, next.versionDir));
              removeSymlink(join(root, 'current'));
              symlinkSync(next.versionDir, join(root, 'current'), 'dir');
              writeFileSync(recordPath, JSON.stringify(next));
              return { status: 1, stderr: 'Bootstrap failed: disk full' };
            },
            relinkCurrent: fault === 'relink' ? () => { throw new Error('EBUSY relink'); } : undefined,
            writeRestoreRecord: fault === 'install.json' ? () => { throw new Error('EACCES record'); } : undefined,
          });
        } catch (error) {
          expect(error).toBeInstanceOf(Error);
          message = (error as Error).message;
        }
        const current = readLinkTarget(join(root, 'current'));
        const record = JSON.parse(readFileSync(recordPath, 'utf8'));
        expect(current).toBe(fault === 'relink' ? next.versionDir : prior.versionDir);
        expect(record).toEqual(fault === 'none' ? prior : next);
        if (fault !== 'install.json') expect(record.versionDir).toBe(current);
        expect(logs).toHaveLength(1);
        for (const why of [message, logs[0]]) {
          expect(why).toContain('Bootstrap failed: disk full');
          if (fault === 'relink') expect(why).toContain('EBUSY relink');
          if (fault === 'install.json') {
            expect(why).toContain('EACCES record');
            expect(why).toContain('current=0.2.15-aaaaaaaaaaaa · install.json=0.2.16-bbbbbbbbbbbb');
          }
        }
      } finally {
        debug.log = original;
        rmSync(root, { recursive: true, force: true });
      }
    });
  }

  test('r3b-realwin 2b: installDevBuild restore() catches relink exceptions so original failure why and dev-install-refused log are preserved', () => {
    const root = devRoot();
    const original = debug.log.bind(debug);
    const refusedLogs: Array<Record<string, unknown>> = [];
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'self-update' && event === 'dev-install-refused') refusedLogs.push({ ...(data ?? {}) });
      return undefined;
    }) as typeof debug.log;
    try {
      let caught: unknown = null;
      try {
        installDevBuild(checkout, sha, {
          installRoot: root,
          runInstaller: () => {
            // Replacing current with a real directory forces relinkInstallCurrent to fail on both POSIX (EISDIR) and win32 (non-symlink refusal).
            removeSymlink(join(root, 'current'));
            mkdirSync(join(root, 'current'), { recursive: true });
            writeFileSync(join(root, 'current', 'keep.txt'), 'real-dir');
            return { status: 1, stderr: 'Bootstrap failed: disk full' };
          },
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const message = (caught as Error).message;
      expect(message).toContain('Installer failed (exit code 1)');
      expect(message).toContain('Bootstrap failed: disk full');
      expect(message).toContain('복원 relink 실패');
      expect(refusedLogs).toHaveLength(1);
      expect(String(refusedLogs[0]?.why)).toContain('Bootstrap failed: disk full');
      expect(typeof refusedLogs[0]?.restoreRelinkError).toBe('string');
      expect(String(refusedLogs[0]?.restoreRelinkError).length).toBeGreaterThan(0);
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({
        versionDir: 'versions/0.2.15-aaaaaaaaaaaa',
        commit: 'aaaaaaaaaaaa',
      });
    } finally {
      debug.log = original;
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rail carries the installed PWA and restarts both services after checkout build failure', async () => {
    const root = devRoot();
    const scratch = mkdtempSync(join(tmpdir(), 'elanous-rail-build-failure-'));
    mkdirSync(join(scratch, 'scripts'), { recursive: true });
    copyFileSync(join(checkout, 'scripts/install.sh'), join(scratch, 'scripts/install.sh'));
    const previousOut = join(root, 'versions/0.2.15-aaaaaaaaaaaa/node_modules/elanous/apps/pwa/out');
    mkdirSync(previousOut, { recursive: true });
    writeFileSync(join(previousOut, 'index.html'), '<html>previous</html>');
    const calls: string[][] = [];
    let now = 0, restarts = 0;
    try {
      const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: scratch }, {
        cliRoot: scratch,
        ledger: { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: () => {} },
        checkout: {
          ...devDeps(root, { buildFails: true, packagePwa: 'none', calls }),
          cliRoot: scratch, os: 'linux', telegramRunnerInstalled: () => true,
          git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${scratch}\n` : args.includes('--verify') ? `${sha}\n` : '', stderr: '' }),
          suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
          restartEdgeRail: async () => { restarts++; return true; },
          railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
            request: async () => Response.json({ ok: true, daemonSha: 'abcdef123', nexusVersion: '0.2.16-dev.0' }) },
        },
      });
      const row = projectRail(readRailRows(root)).last;
      expect(calls.filter(c => c.join(' ') === 'bun bin/elanous.mjs nexus build')).toHaveLength(1);
      const buildIndex = calls.findIndex(c => c.join(' ') === 'bun bin/elanous.mjs nexus build');
      const installIndex = calls.findIndex(c => c[0] === 'bash' && c[1] === join(scratch, 'scripts/install.sh'));
      expect(installIndex).toBeGreaterThan(buildIndex);
      expect(result.exitCode).toBe(0);
      expect(row?.rc).toBe(0);
      expect(row?.detail).toContain('installed=0.2.16-dev.0 nexus=0.2.16-dev.0');
      expect(restarts).toBe(1);
      expect(calls.filter(c => c.join(' ') === 'systemctl --user restart elanous-telegram.service')).toHaveLength(1);
      expect(readFileSync(join(root, 'current/node_modules/elanous/apps/pwa/out/index.html'), 'utf8')).toBe('<html>previous</html>');
    } finally { rmSync(root, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); }
  });

  test('rail still restarts Telegram when Nexus restart fails', async () => {
    const root = devRoot();
    const scratch = mkdtempSync(join(tmpdir(), 'elanous-rail-nexus-failure-'));
    mkdirSync(join(scratch, 'scripts'), { recursive: true });
    copyFileSync(join(checkout, 'scripts/install.sh'), join(scratch, 'scripts/install.sh'));
    const previousOut = join(root, 'versions/0.2.15-aaaaaaaaaaaa/node_modules/elanous/apps/pwa/out');
    mkdirSync(previousOut, { recursive: true });
    writeFileSync(join(previousOut, 'index.html'), '<html>previous</html>');
    const calls: string[][] = [];
    let restarts = 0;
    try {
      const result = await runSelfUpdate({ dev: true, restart: true, from: scratch }, {
        ...devDeps(root, { buildFails: true, packagePwa: 'none', calls }),
        cliRoot: scratch, os: 'linux', telegramRunnerInstalled: () => true,
        git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${scratch}\n` : args.includes('--verify') ? `${sha}\n` : '', stderr: '' }),
        suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
        restartEdgeRail: async () => { restarts++; return false; },
        railSeams: { stateRoot: root, host: 'host-a', incident: () => {} },
      });
      expect(result.exitCode).toBe(1);
      expect(restarts).toBeGreaterThan(0);
      expect(calls.filter(c => c.join(' ') === 'systemctl --user restart elanous-telegram.service')).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); }
  });

  test('dev install builds a missing PWA before switching and refuses the switch when that build fails', async () => {
    const root = devRoot();
    const scratch = mkdtempSync(join(tmpdir(), 'elanous-dev-pwa-checkout-'));
    mkdirSync(join(scratch, 'scripts'), { recursive: true });
    copyFileSync(join(checkout, 'scripts/install.sh'), join(scratch, 'scripts/install.sh'));
    const repoOut = join(checkout, 'apps/pwa/out');
    const repoMarker = join(repoOut, 'index.html');
    const repoPresent = existsSync(repoMarker);
    const out = join(scratch, 'apps/pwa/out');
    const depsFor = (installRoot: string, opts: { pwaOut?: boolean; buildFails?: boolean }) => ({
      ...devDeps(installRoot, opts),
      cliRoot: scratch,
      git: (_cwd: string, args: string[]) => {
        if (args.includes('--show-toplevel')) return { status: 0, stdout: `${scratch}\n`, stderr: '' };
        if (args.includes('--verify')) return { status: 0, stdout: `${sha}\n`, stderr: '' };
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    try {
      const built = await runSelfUpdate({ dev: true, from: scratch }, depsFor(root, { pwaOut: true }));
      expect(built.exitCode).toBe(0);
      expect(existsSync(join(out, 'index.html'))).toBe(true);
      expect(existsSync(repoMarker)).toBe(repoPresent);
      const failedRoot = devRoot();
      rmSync(out, { recursive: true, force: true });
      const failed = await runSelfUpdate({ dev: true, from: scratch }, depsFor(failedRoot, { buildFails: true }));
      expect(failed.exitCode).toBe(1);
      expect(failed.reason).toContain('PWA 빌드 실패');
      expect(failed.reason).toContain('current 를 바꾸지 않음');
      expect(readLinkTarget(join(failedRoot, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(JSON.parse(readFileSync(join(failedRoot, 'install.json'), 'utf8'))).toMatchObject({ versionDir: 'versions/0.2.15-aaaaaaaaaaaa' });
      expect(existsSync(repoMarker)).toBe(repoPresent);
      expect(out.startsWith(scratch)).toBe(true);
      expect(scratch.startsWith(tmpdir()) || scratch.startsWith('/private/tmp') || scratch.startsWith('/var/folders')).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('PWA-RUNTIME-LEAN: dev install rebuilds a checkout PWA whose marker is another commit, or that has none, skips a matching one, and installs with the stale PWA when that rebuild fails', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'elanous-dev-pwa-stale-'));
    mkdirSync(join(scratch, 'scripts'), { recursive: true });
    copyFileSync(join(checkout, 'scripts/install.sh'), join(scratch, 'scripts/install.sh'));
    const out = join(scratch, 'apps/pwa/out');
    const roots: string[] = [];
    const depsFor = (opts: { buildFails?: boolean; markerCommit?: string; calls: string[][] }) => {
      const root = devRoot();
      roots.push(root);
      return {
        root,
        deps: {
          ...devDeps(root, opts),
          cliRoot: scratch,
          git: (_cwd: string, args: string[]) => {
            if (args.includes('--show-toplevel')) return { status: 0, stdout: `${scratch}\n`, stderr: '' };
            if (args.includes('--verify')) return { status: 0, stdout: `${sha}\n`, stderr: '' };
            return { status: 0, stdout: '', stderr: '' };
          },
        },
      };
    };
    const builds = (calls: string[][]) => calls.filter((c) => c.join(' ') === 'bun bin/elanous.mjs nexus build').length;
    const adopts = (calls: string[][]) => calls.filter((c) => c.join(' ') === 'bun apps/pwa/scripts/static-generation.ts adopt-packaged').length;
    try {
      // Stale: a real-directory out built for another commit → adopt, then rebuild.
      mkdirSync(join(out, '_next'), { recursive: true });
      writeFileSync(join(out, 'index.html'), '<html>old</html>');
      writeFileSync(join(out, '_next', 'app.js'), 'old');
      writeFileSync(join(out, 'elanous-pwa-build.json'), JSON.stringify({ commit: 'b'.repeat(40) }));
      const staleCalls: string[][] = [];
      const stale = depsFor({ calls: staleCalls, markerCommit: sha });
      const rebuilt = await runSelfUpdate({ dev: true, from: scratch }, stale.deps);
      expect(rebuilt.exitCode).toBe(0);
      expect(adopts(staleCalls)).toBe(1);
      expect(builds(staleCalls)).toBe(1);

      // Fresh: marker names HEAD → no build at all.
      const freshCalls: string[][] = [];
      const fresh = depsFor({ calls: freshCalls });
      expect((await runSelfUpdate({ dev: true, from: scratch }, fresh.deps)).exitCode).toBe(0);
      expect(builds(freshCalls)).toBe(0);

      // No marker (built before markers existed · HQ kept packing its 11-16 screen on 12-22): rebuilt like any other commit's.
      rmSync(join(out, 'elanous-pwa-build.json'));
      const legacyCalls: string[][] = [];
      const legacy = depsFor({ calls: legacyCalls, markerCommit: sha });
      expect((await runSelfUpdate({ dev: true, from: scratch }, legacy.deps)).exitCode).toBe(0);
      expect(builds(legacyCalls)).toBe(1);
      expect(readFileSync(join(out, 'elanous-pwa-build.json'), 'utf8')).toContain(sha);

      // Stale and the rebuild fails → install still proceeds with the older PWA and says so.
      writeFileSync(join(out, 'elanous-pwa-build.json'), JSON.stringify({ commit: 'c'.repeat(40) }));
      const errors: string[] = [];
      const failCalls: string[][] = [];
      const failing = depsFor({ calls: failCalls, buildFails: true });
      const kept = await runSelfUpdate({ dev: true, from: scratch }, { ...failing.deps, out: { log: () => {}, error: (s: string) => { errors.push(s); } } });
      expect(builds(failCalls)).toBe(1);
      expect(kept.exitCode).toBe(0);
      expect(errors.join('\n')).toContain('pwa.lean fallback=stale-out reason=checkout-build-failed');
      expect(readLinkTarget(join(failing.root, 'current'))).toBe(`versions/0.2.16-dev.0-${sha12}`);

      // A stub out (no _next — e.g. a test's 18-byte index.html) is not a fallback: set aside, and a failed build refuses.
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, 'index.html'), '<html>built</html>');
      writeFileSync(join(out, 'elanous-pwa-build.json'), JSON.stringify({ commit: 'd'.repeat(40) }));
      const stubCalls: string[][] = [];
      const stub = depsFor({ calls: stubCalls, buildFails: true });
      const refused = await runSelfUpdate({ dev: true, from: scratch }, stub.deps);
      expect(builds(stubCalls)).toBe(1);
      expect(adopts(stubCalls)).toBe(0);
      expect(refused.exitCode).toBe(1);
      expect(refused.reason).toContain('current 를 바꾸지 않음');
      expect(readdirSync(join(scratch, 'apps/pwa')).some((name) => name.startsWith('out.invalid-'))).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    }
  });

  test('--rollback returns current to previous; omitting previous makes rollback fail', async () => {
    const root = devRoot();
    try {
      await runSelfUpdate({ dev: true, from: checkout, skipPwaBuild: true }, devDeps(root));
      const back = await runSelfUpdate({ rollback: true }, devDeps(root));
      expect(back.exitCode).toBe(0);
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
      expect(back.reason).toContain('0.2.15-aaaaaaaaaaaa');
      // EDGE-RAIL-VERIFY: rollback metadata matches the restored version (05:30 incident left commit=0010… after rollback).
      expect(JSON.parse(readFileSync(join(root, 'install.json'), 'utf8'))).toMatchObject({ version: '0.2.15', commit: 'aaaaaaaaaaaa', versionDir: 'versions/0.2.15-aaaaaaaaaaaa' });
      const wiped = JSON.parse(readFileSync(join(root, 'install.json'), 'utf8')) as { previous?: string };
      delete wiped.previous;
      writeFileSync(join(root, 'install.json'), JSON.stringify(wiped));
      const refused = await runSelfUpdate({ rollback: true }, devDeps(root));
      expect(refused.exitCode).toBe(2);
      expect(refused.reason).toContain('rollback 거부');
      expect(readLinkTarget(join(root, 'current'))).toBe('versions/0.2.15-aaaaaaaaaaaa');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a release update over a dev channel logs dev-replaced and the test guard performs zero live restarts', async () => {
    const prefix = mkdtempSync(join(tmpdir(), 'elanous-dev-replaced-'));
    const packageRoot = join(prefix, 'versions', '0.2.16-dev.0-dev.abcdef123456', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    writeFileSync(join(prefix, 'install.json'), JSON.stringify({
      version: '0.2.16-dev.0', versionDir: 'versions/0.2.16-dev.0-dev.abcdef123456', commit: sha12, channel: 'dev', previous: 'versions/0.2.15-aaaaaaaaaaaa',
      source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz',
    }));
    const seen: Array<Record<string, unknown>> = [];
    const original = debug.log.bind(debug);
    debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
      if (category === 'self-update' && event === 'dev-replaced') seen.push({ ...(data ?? {}) });
      return undefined;
    }) as typeof debug.log;
    const calls: string[] = [];
    try {
      const result = await runReleaseUpdate({ restart: true }, {
        packageRoot,
        fetchInstaller: async () => 'echo installer',
        fetchLatestVersion: async () => '0.2.16',
        // This fixture has no real daemon: never poll the live nexus after a mocked restart.
        verifyRestart: async () => ({ ok: false }),
        run: (command) => {
          calls.push(command);
          if (command === 'bash') {
            writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.2.16', versionDir: 'versions/0.2.16', commit: 'bbbbbbbbbbbb' }));
          }
          return { status: 0, stderr: '' };
        },
        os: 'darwin', uid: 501,
        out: { log: () => {}, error: () => {} },
      });
      expect(seen).toEqual([{ from: 'versions/0.2.16-dev.0-dev.abcdef123456', to: 'versions/0.2.16' }]);
      expect(result.exitCode).toBe(0);
      expect(calls).toContain('bash');
    } finally {
      debug.log = original;
      rmSync(prefix, { recursive: true, force: true });
    }
    expect(liveRestartBlocked({ ...process.env, NODE_ENV: 'test' })).toBe(true);
    expect(liveRestartBlocked({ ...process.env, NODE_ENV: 'production', ELANOUS_TEST_HOME: '/tmp/elanous-test-home' })).toBe(true);
    const guarded = fixture();
    delete guarded.deps.allowLiveRestart;
    const guardedResult = await runSelfUpdate({ restart: true }, guarded.deps);
    expect(guardedResult.restarted).toBe(false);
    expect(guardedResult.reason).toContain('실물 재시작 0');
    expect(guarded.calls.some((call) => call.startsWith('launchctl') || call.startsWith('systemctl'))).toBe(false);
  });
});

test('판올림 알림 — 재시작이면 «새로고침» 두 줄 · 판이 없으면 null', () => {
  const t = formatUpdateNotice({ installedVersion: '0.2.4-dev.0-abc', restarted: true, decision: null })!;
  expect(t).toContain('0.2.4-dev.0-abc');
  expect(t).toContain('넥서스 재시작함');
  expect(t).toContain('새로고침');
  expect(formatUpdateNotice({ installedVersion: 'x', restarted: false, decision: null })).toContain('재시작 안 함');
  expect(formatUpdateNotice({ installedVersion: null, restarted: false, decision: null })).toBeNull();
});

describe('proveDevOverRelease — SELF-UPDATE-DEV-OVER-RELEASE', () => {
  const release = { version: '0.4.6', commit: 'a'.repeat(40) };
  const git = (answers: Record<string, { status: number; stdout?: string }>) => (args: string[]) => {
    const hit = answers[args.join(' ')];
    return { status: hit?.status ?? 1, stdout: hit?.stdout ?? '' };
  };
  test('installed commit is an ancestor of HEAD → ok (installed-commit)', () => {
    expect(proveDevOverRelease(release, '0.4.6-dev.0', git({ [`merge-base --is-ancestor ${'a'.repeat(40)} HEAD`]: { status: 0 } })))
      .toEqual({ ok: true, releaseVersion: '0.4.6', via: 'installed-commit' });
  });
  test('public release commit absent, tag v0.4.6 present and HEAD past it → ok (release-tag)', () => {
    const tag = 't'.repeat(40);
    expect(proveDevOverRelease(release, '0.4.6-dev.0', git({
      'rev-parse --verify --quiet refs/tags/v0.4.6^{commit}': { status: 0, stdout: `${tag}\n` },
      [`merge-base HEAD ${tag}`]: { status: 0, stdout: 'b'.repeat(40) },
    }))).toEqual({ ok: true, releaseVersion: '0.4.6', via: 'release-tag' });
  });
  test('HEAD before the release tag → refused (a real step back)', () => {
    const tag = 't'.repeat(40);
    const proof = proveDevOverRelease(release, '0.4.6-dev.0', git({
      'rev-parse --verify --quiet refs/tags/v0.4.6^{commit}': { status: 0, stdout: tag },
      [`merge-base --is-ancestor HEAD ${tag}`]: { status: 0 },
      [`merge-base HEAD ${tag}`]: { status: 0, stdout: 'x' },
    }));
    expect(proof.ok).toBe(false);
  });
  test('another line, a release over a release, an installed dev build, or no proof → refused', () => {
    const always = () => ({ status: 0, stdout: 'x' });
    expect(proveDevOverRelease(release, '0.4.5-dev.0', always).ok).toBe(false);
    expect(proveDevOverRelease(release, '0.4.7', always).ok).toBe(false);
    expect(proveDevOverRelease({ version: '0.4.6-dev.0', commit: 'a'.repeat(40) }, '0.4.6-dev.1', always).ok).toBe(false);
    expect(proveDevOverRelease(release, '0.4.6-dev.0', () => ({ status: 1, stdout: '' })).ok).toBe(false);
    expect(proveDevOverRelease(null, '0.4.6-dev.0', always).ok).toBe(false);
  });
});


const APP_DOOR_EN = 'self-update: Update from the app. This CLI was installed by the Elanous desktop app, so open Elanous › Check for Updates… in the app.';
const APP_DOOR_KO = 'self-update: 앱에서 업데이트하세요. 이 PC의 Elanous는 데스크톱 앱에서 설치되었으므로 앱의 Elanous › 업데이트 확인… 메뉴를 여세요.';

describe.skipIf(platform() === 'win32')('desktop app installed executable (Unix PTY fixture)', () => {
  for (const tty of [true, false]) {
    test(`real command ${tty ? 'with' : 'without'} terminal prints only the app menu`, () => {
      const root = mkdtempSync(join(tmpdir(), 'self-update-exec-'));
      try {
        const f = installedCommandFixture(root);
        const result = f.run(join(root, 'resources', 'cli', 'elanous.tgz'), tty);
        expect(result).toEqual({ rc: 2, stdout: `${APP_DOOR_EN}\n`, stderr: '', error: null });
      } finally { rmSync(root, { recursive: true, force: true }); }
    }, 60_000);
  }
  test('real command keeps release and checkout dry-run and actor behavior', () => {
    const root = mkdtempSync(join(tmpdir(), 'self-update-exec-routes-'));
    try {
      const f = installedCommandFixture(root);
      for (const source of ['https://example.invalid/releases/latest/download/elanous.tgz', f.checkout]) {
        expect(f.run(source, false, true)).toEqual({ rc: 0, stdout: 'self-update: dry-run: 설치 파일을 변경하지 않았습니다 (현재 1.0.0)\n', stderr: '', error: null });
        const result = f.run(source, false);
        expect(result.rc).toBe(2);
        expect(result.stdout).toStartWith('self-update: rail ledger refused: no actor — set one of ELANOUS_ACTOR · ELANOUS_TRACK · ELANOUS_SEAT (or run it from a terminal)');
        expect(result.stderr).toBe('');
        expect(result.error).toBeNull();
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});

describe('desktop app update door', () => {
  for (const tty of [true, false]) {
    test(`app install ${tty ? 'with' : 'without'} terminal names the app menu before rail`, async () => {
      const prefix = mkdtempSync(join(tmpdir(), 'self-update-app-'));
      const cliRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
      mkdirSync(cliRoot, { recursive: true });
      writeFileSync(join(prefix, 'install.json'), JSON.stringify({ source: 'C:\\Users\\test\\AppData\\Local\\Programs\\Elanous\\resources\\cli\\elanous.tgz' }));
      const lines: string[] = [];
      const before = process.env.ELANOUS_LANG;
      process.env.ELANOUS_LANG = 'en';
      try {
        const result = await runUpdateThroughRailLedger({}, { cliRoot, checkout: { out: { log: s => lines.push(s), error: s => lines.push(s) } }, ledger: { stateRoot: prefix, env: {}, terminal: { tty, user: 'tester' }, incident: () => {} } });
        expect(result.exitCode).toBe(2);
        expect(lines).toEqual([APP_DOOR_EN]);
      } finally { if (before === undefined) delete process.env.ELANOUS_LANG; else process.env.ELANOUS_LANG = before; rmSync(prefix, { recursive: true, force: true }); }
    });
  }
});


test('desktop app update door emits Korean as UTF-8 text', async () => {
  const prefix = mkdtempSync(join(tmpdir(), 'self-update-app-ko-'));
  const cliRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
  mkdirSync(cliRoot, { recursive: true });
  writeFileSync(join(prefix, 'install.json'), JSON.stringify({ source: join(prefix, 'resources', 'cli', 'elanous.tgz') }));
  const lines: string[] = [];
  const before = process.env.ELANOUS_LANG;
  process.env.ELANOUS_LANG = 'ko';
  try {
    const result = await runUpdateThroughRailLedger({}, { cliRoot, checkout: { out: { log: s => lines.push(s), error: s => lines.push(s) } }, ledger: { stateRoot: prefix, env: {}, terminal: { tty: false, user: null }, incident: () => {} } });
    expect(result.exitCode).toBe(2);
    expect(lines).toEqual([APP_DOOR_KO]);
    expect(Buffer.from(lines[0]!, 'utf8').toString('utf8')).toBe(APP_DOOR_KO);
  } finally { if (before === undefined) delete process.env.ELANOUS_LANG; else process.env.ELANOUS_LANG = before; rmSync(prefix, { recursive: true, force: true }); }
});
