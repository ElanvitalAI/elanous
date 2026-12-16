import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { argvReferencesVersion, assessRailSafe, createInstallDirSymlink, installDevBuild, normalizeInstallLinkTarget, relinkInstallCurrent, rollbackDevInstall, runSelfUpdate } from '../../../cli/self-update.js';
import { debug } from '../../../debug/log.js';

type FailureCategory = 'product-defect' | 'test-assumption' | 'posix-only';

interface TriageRow {
  readonly id: number;
  readonly suite: string;
  readonly testName: string;
  readonly category: FailureCategory;
  readonly reason: string;
}

const TRIAGE_ROWS: readonly TriageRow[] = [
  { id: 1, suite: 'runReleaseUpdate', testName: 'decision-drift: the release install and prune decisions are identical for either shadow verdict', category: 'product-defect', reason: 'argvReferencesVersion lookahead rejects Windows backslash separator after version dir' },
  { id: 2, suite: 'runReleaseUpdate', testName: 'production release path observes held versions and active release runs without changing install decisions', category: 'product-defect', reason: 'argvReferencesVersion lookahead rejects Windows backslash separator after version dir' },
  { id: 3, suite: 'self-update installation routing', testName: 'installed CLI selects the release installer; an explicit checkout keeps the git path', category: 'test-assumption', reason: 'expects install.sh/bash on win32 without win32 shell seam and hardcodes / in checkout install.sh path' },
  { id: 4, suite: 'self-update routing by install source', testName: 'installed --dry-run does not invoke either installer or change install.json/current for release and checkout sources', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 5, suite: 'self-update routing by install source', testName: 'installed --dry-run keeps invalid source and versioned checkout fail-closed without writes', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 6, suite: 'self-update routing by install source', testName: 'a checkout-sourced install (this machine: source = pilot checkout) updates from that checkout, never from a release', category: 'test-assumption', reason: 'hardcodes forward slash in checkout/scripts/install.sh instead of path.join' },
  { id: 7, suite: 'self-update routing by install source', testName: 'release base follows install source, preserves public source and refuses tailnet to public env', category: 'test-assumption', reason: 'expects install.sh URL on win32 where runReleaseUpdate selects install.ps1' },
  { id: 8, suite: 'self-update routing by install source', testName: 'the release installer URL follows ELANOUS_RELEASE_BASE (mirror or file:// fixture)', category: 'test-assumption', reason: 'expects install.sh URL on win32 where runReleaseUpdate selects install.ps1' },
  { id: 9, suite: 'self-update — injected commands only', testName: 'decides before installation, restarts exactly once after successful install with consent', category: 'test-assumption', reason: 'hardcodes forward slash in checkout/scripts/install.sh instead of path.join' },
  { id: 10, suite: 'self-update — injected commands only', testName: 'a successful build precedes install and carries checkout HEAD and build timestamp through JSON result', category: 'test-assumption', reason: 'hardcodes forward slash in checkout/scripts/install.sh instead of path.join' },
  { id: 11, suite: 'self-update — injected commands only', testName: 'explicit --skip-pwa-build preserves the checkout install path without running a build', category: 'test-assumption', reason: 'hardcodes forward slash in checkout/scripts/install.sh instead of path.join' },
  { id: 12, suite: 'self-update — injected commands only', testName: 'installation routing forwards explicit skip to the checkout', category: 'test-assumption', reason: 'hardcodes forward slash in checkout/scripts/install.sh instead of path.join' },
  { id: 13, suite: 'assessRailSafe — shadow predicate', testName: 'a process argv naming a planned-to-prune version reports held-version', category: 'product-defect', reason: 'argvReferencesVersion fails when Windows join() backslash path is matched against forward/backslash argv' },
  { id: 14, suite: 'assessRailSafe — shadow predicate', testName: 'resolves pgrep PID-only output to argv for held versions and release runs', category: 'product-defect', reason: 'argvReferencesVersion fails when Windows join() backslash path is matched against forward/backslash argv' },
  { id: 15, suite: 'assessRailSafe — shadow predicate', testName: 'reports exact shadow verdicts from argv probes for all process combinations', category: 'test-assumption', reason: 'hardcodes POSIX /install/versions/ escaped regex in queried pattern assertion' },
  { id: 16, suite: 'planVersionPrune', testName: 'checkout pruning keeps a referenced cwd and removes it after the injected scan no longer names it; a missing scan prunes nothing', category: 'posix-only', reason: 'tests macOS ps/lsof (-F pfn) and process.getuid(); Windows relies on OS open-file/cwd locks' },
  { id: 17, suite: 'self-update --dev and --rollback', testName: '--dev installs versions/<ver>-dev.<sha12>, moves current, and keeps channel=dev plus previous', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 18, suite: 'self-update --dev and --rollback', testName: '--dev --skip-pwa-build carries the previous generation into the new version instead of a dangling out', category: 'product-defect', reason: 'ensureDevInstallPwa removes dir symlinks with non-recursive rmSync and test creates non-dir symlink + asserts POSIX readlinkSync' },
  { id: 19, suite: 'self-update --dev and --rollback', testName: '--dev --skip-pwa-build with nothing to carry refuses the switch and leaves no dangling out', category: 'product-defect', reason: 'relinkInstallCurrent creates non-dir symlink and renames over existing dir symlink on win32 + test asserts POSIX readlinkSync' },
  { id: 20, suite: 'self-update --dev and --rollback', testName: '--dev refuses an empty install: current and install.json stay on the previous version (10-06 05:30 incident)', category: 'product-defect', reason: 'relinkInstallCurrent creates non-dir symlink and renames over existing dir symlink on win32 + test asserts POSIX readlinkSync' },
  { id: 21, suite: 'self-update --dev and --rollback', testName: '--dev restores current and install.json when the installer moves current and then fails (rc≠0)', category: 'product-defect', reason: 'relinkInstallCurrent creates non-dir symlink and renames over existing dir symlink on win32 + test asserts POSIX readlinkSync' },
  { id: 22, suite: 'self-update --dev and --rollback', testName: 'current is never relinked to a version directory without its entry file', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 23, suite: 'self-update --dev and --rollback', testName: 'dev install builds a missing PWA before switching and refuses the switch when that build fails', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 24, suite: 'self-update --dev and --rollback', testName: 'PWA-RUNTIME-LEAN: dev install rebuilds a checkout PWA whose marker is another commit, skips a matching or marker-less one, and installs with the stale PWA when that rebuild fails', category: 'test-assumption', reason: 'readlinkSync returns Windows backslash target versions\\... instead of POSIX versions/...' },
  { id: 25, suite: 'self-update --dev and --rollback', testName: '--rollback returns current to previous; omitting previous makes rollback fail', category: 'product-defect', reason: 'relinkInstallCurrent creates non-dir symlink and renames over existing dir symlink on win32 + test asserts POSIX readlinkSync' },
];

async function observe() {
  const entries = [
    { name: '0.1.0-111111111111', mtimeMs: 3 },
    { name: '0.1.0-222222222222', mtimeMs: 1 },
    { name: '0.2.0-333333333333', mtimeMs: 2 },
  ];
  const winVersions = 'C:\\Users\\demo\\AppData\\Local\\elanous\\versions';
  const winHeldPath = `${winVersions}\\0.1.0-222222222222`;
  const heldBackslash = assessRailSafe({
    os: 'win32',
    entries,
    current: '0.2.0-333333333333',
    daemonSha: '111111111111',
    keep: 1,
    versionsDir: winVersions,
    listProcesses: (pattern) => pattern.includes('222222222222')
      ? { status: 0, stdout: `node ${winHeldPath}\\bin\\elanous.mjs run\n`, stderr: '' }
      : { status: 1, stdout: '', stderr: '' },
    isReleaseRunActive: () => false,
  });
  assert.deepEqual(heldBackslash, {
    wouldBlock: true,
    reasons: ['held-version'],
    heldVersions: ['0.1.0-222222222222'],
    releaseRunActive: false,
  });

  const heldForward = assessRailSafe({
    os: 'win32',
    entries,
    current: '0.2.0-333333333333',
    daemonSha: '111111111111',
    keep: 1,
    versionsDir: winVersions,
    listProcesses: (pattern) => pattern.includes('222222222222')
      ? { status: 0, stdout: 'node c:/Users/demo/AppData/Local/elanous/versions/0.1.0-222222222222/bin/elanous.mjs serve\n', stderr: '' }
      : { status: 1, stdout: '', stderr: '' },
    isReleaseRunActive: () => false,
  });
  assert.deepEqual(heldForward, {
    wouldBlock: true,
    reasons: ['held-version'],
    heldVersions: ['0.1.0-222222222222'],
    releaseRunActive: false,
  });

  const siblingNotHeld = assessRailSafe({
    os: 'win32',
    entries,
    current: '0.2.0-333333333333',
    daemonSha: '111111111111',
    keep: 1,
    versionsDir: winVersions,
    listProcesses: (pattern) => pattern.includes('222222222222')
      ? { status: 0, stdout: `node ${winHeldPath}9\\bin\\elanous.mjs serve\n`, stderr: '' }
      : { status: 1, stdout: '', stderr: '' },
    isReleaseRunActive: () => false,
  });
  assert.deepEqual(siblingNotHeld, {
    wouldBlock: false,
    reasons: [],
    heldVersions: [],
    releaseRunActive: false,
  });

  // POSIX behavior invariant
  assert.equal(argvReferencesVersion('node /install/versions/0.1.0-222222222222/bin/elanous.mjs', '/install/versions/0.1.0-222222222222', 'darwin'), true);
  assert.equal(argvReferencesVersion('node /install/versions/0.1.0-222222222222\\bin\\elanous.mjs', '/install/versions/0.1.0-222222222222', 'darwin'), false);

  // win32 relinkInstallCurrent + normalizeInstallLinkTarget in an isolated temp dir (zero writes to real install root/home)
  const root = mkdtempSync(join(tmpdir(), 'win-self-update-relink-'));
  try {
    const prev = '0.2.15-aaaaaaaaaaaa';
    const next = '0.2.16-bbbbbbbbbbbb';
    const empty = '0.2.17-cccccccccccc';
    for (const ver of [prev, next]) {
      mkdirSync(join(root, 'versions', ver, 'node_modules', 'elanous', 'bin'), { recursive: true });
      // ps1-encoding: not-ps1 versioned JavaScript CLI stub
      writeFileSync(join(root, 'versions', ver, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
    }
    mkdirSync(join(root, 'versions', empty), { recursive: true });
    createInstallDirSymlink(
      join('versions', prev),
      join(root, 'current'),
      join(root, 'versions', prev),
      platform(),
      { allowedRoot: join(root, 'versions') },
    );
    relinkInstallCurrent(root, next, 'win32');
    assert.equal(normalizeInstallLinkTarget(readlinkSync(join(root, 'current')), join(root, 'current'), 'win32'), `versions/${next}`);
    assert.deepEqual(readdirSync(root).filter((name) => name.startsWith('.current-')), []);
    assert.throws(() => relinkInstallCurrent(root, empty, 'win32'), /빈 판/);
    assert.equal(normalizeInstallLinkTarget('versions\\0.2.15-aaaaaaaaaaaa', 'C:\\Users\\demo\\elanous\\current', 'win32'), 'versions/0.2.15-aaaaaaaaaaaa');
    assert.equal(normalizeInstallLinkTarget('C:\\Users\\demo\\elanous\\versions\\0.2.15-aaaaaaaaaaaa\\', 'C:\\Users\\demo\\elanous\\current', 'win32'), 'versions/0.2.15-aaaaaaaaaaaa');
    assert.equal(normalizeInstallLinkTarget('\\\\?\\C:\\Users\\demo\\elanous\\versions\\0.2.15-aaaaaaaaaaaa\\', 'C:\\Users\\demo\\elanous\\current', 'win32'), 'versions/0.2.15-aaaaaaaaaaaa');
    assert.equal(normalizeInstallLinkTarget('\\??\\C:\\Users\\demo\\elanous\\versions\\0.2.15-aaaaaaaaaaaa', 'C:\\Users\\demo\\elanous\\current', 'win32'), 'versions/0.2.15-aaaaaaaaaaaa');
    assert.equal(normalizeInstallLinkTarget('versions/0.2.15-aaaaaaaaaaaa', '/tmp/elanous/current', 'darwin'), 'versions/0.2.15-aaaaaaaaaaaa');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  // Row 1: «진짜 디렉터리 current 거절»
  const realDirRoot = mkdtempSync(join(tmpdir(), 'win-self-update-realdir-'));
  let realDirCurrentRefused: {
    row: string;
    refused: boolean;
    refusalReasonMatched: boolean;
    callerExitCode: number;
    callerReasonMatched: boolean;
    stillDirectory: boolean;
    sentinelIntact: boolean;
    installJsonUnchanged: boolean;
    leftoverTemps: string[];
  };
  try {
    const prev = '0.2.15-aaaaaaaaaaaa';
    const next = '0.2.16-bbbbbbbbbbbb';
    for (const ver of [prev, next]) {
      mkdirSync(join(realDirRoot, 'versions', ver, 'node_modules', 'elanous', 'bin'), { recursive: true });
      // ps1-encoding: not-ps1 real-directory JavaScript CLI stub
      writeFileSync(join(realDirRoot, 'versions', ver, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
    }
    const realCurrent = join(realDirRoot, 'current');
    mkdirSync(realCurrent, { recursive: true });
    // ps1-encoding: not-ps1 rollback sentinel text
    writeFileSync(join(realCurrent, 'keep.txt'), 'preserve-me');
    const installBefore = JSON.stringify({
      version: '0.2.16',
      versionDir: `versions/${next}`,
      previous: `versions/${prev}`,
      commit: 'bbbbbbbbbbbb',
    });
    // ps1-encoding: not-ps1 original install JSON
    writeFileSync(join(realDirRoot, 'install.json'), installBefore);
    let refused = false;
    let directReason = '';
    try {
      relinkInstallCurrent(realDirRoot, next, 'win32');
    } catch (error) {
      refused = true;
      directReason = error instanceof Error ? error.message : String(error);
    }
    const callerResult = await runSelfUpdate(
      { rollback: true },
      {
        installRoot: realDirRoot,
        relinkCurrent: (name) => relinkInstallCurrent(realDirRoot, name, 'win32'),
        out: { log: () => {}, error: () => {} },
      },
    );
    const st = lstatSync(realCurrent);
    realDirCurrentRefused = {
      row: '진짜 디렉터리 current 거절',
      refused,
      refusalReasonMatched: directReason.includes('current 가 링크가 아니다'),
      callerExitCode: callerResult.exitCode,
      callerReasonMatched: callerResult.reason.includes('rollback relink 실패') && callerResult.reason.includes('current 가 링크가 아니다'),
      stillDirectory: st.isDirectory() && !st.isSymbolicLink(),
      sentinelIntact: readFileSync(join(realCurrent, 'keep.txt'), 'utf8') === 'preserve-me',
      installJsonUnchanged: readFileSync(join(realDirRoot, 'install.json'), 'utf8') === installBefore,
      leftoverTemps: readdirSync(realDirRoot).filter((name) => name.startsWith('.current-')),
    };
    assert.deepEqual(realDirCurrentRefused, {
      row: '진짜 디렉터리 current 거절',
      refused: true,
      refusalReasonMatched: true,
      callerExitCode: 2,
      callerReasonMatched: true,
      stillDirectory: true,
      sentinelIntact: true,
      installJsonUnchanged: true,
      leftoverTemps: [],
    });
  } finally {
    rmSync(realDirRoot, { recursive: true, force: true });
  }

  // Row 2: «백업 경로 실패 시 옛 current 유지»
  const backupFailRoot = mkdtempSync(join(tmpdir(), 'win-self-update-backupfail-'));
  let refusedRestore: { row: string; current: string; recorded: string };
  let backupFailureKeepsCurrent: {
    row: string;
    failedCode: string;
    swapFailedCode: string;
    backupRestored: boolean;
    currentTarget: string;
    leftoverTemps: string[];
  };
  try {
    const prev = '0.2.15-aaaaaaaaaaaa';
    const next = '0.2.16-bbbbbbbbbbbb';
    for (const ver of [prev, next]) {
      mkdirSync(join(backupFailRoot, 'versions', ver, 'node_modules', 'elanous', 'bin'), { recursive: true });
      // ps1-encoding: not-ps1 backup failure JavaScript CLI stub
      writeFileSync(join(backupFailRoot, 'versions', ver, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
    }
    const backupCurrent = join(backupFailRoot, 'current');
    createInstallDirSymlink(
      join('versions', prev),
      backupCurrent,
      join(backupFailRoot, 'versions', prev),
      platform(),
      { allowedRoot: join(backupFailRoot, 'versions') },
    );
    let failedCode = '';
    try {
      relinkInstallCurrent(backupFailRoot, next, 'win32', {
        renameSync: ((from: string, to: string) => {
          if (from === backupCurrent && to.includes('.current-prev-')) {
            const err = new Error('EBUSY: backup rename locked') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          renameSync(from, to);
        }) as typeof renameSync,
      });
    } catch (error) {
      failedCode = (error as NodeJS.ErrnoException).code ?? 'ERR';
    }
    assert.equal(normalizeInstallLinkTarget(readlinkSync(backupCurrent), backupCurrent, 'win32'), `versions/${prev}`);
    assert.deepEqual(readdirSync(backupFailRoot).filter((name) => name.startsWith('.current-')), []);

    let swapFailedCode = '';
    let backupRestored = false;
    try {
      relinkInstallCurrent(backupFailRoot, next, 'win32', {
        renameSync: ((from: string, to: string) => {
          if (from.includes('.current-dev-') && to === backupCurrent) {
            const err = new Error('EBUSY: swap rename locked') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          if (from.includes('.current-prev-') && to === backupCurrent) {
            backupRestored = true;
          }
          renameSync(from, to);
        }) as typeof renameSync,
      });
    } catch (error) {
      swapFailedCode = (error as NodeJS.ErrnoException).code ?? 'ERR';
    }
    backupFailureKeepsCurrent = {
      row: '백업 경로 실패 시 옛 current 유지',
      failedCode,
      swapFailedCode,
      backupRestored,
      currentTarget: normalizeInstallLinkTarget(readlinkSync(backupCurrent), backupCurrent, 'win32'),
      leftoverTemps: readdirSync(backupFailRoot).filter((name) => name.startsWith('.current-')),
    };
    assert.deepEqual(backupFailureKeepsCurrent, {
      row: '백업 경로 실패 시 옛 current 유지',
      failedCode: 'EBUSY',
      swapFailedCode: 'EBUSY',
      backupRestored: true,
      currentTarget: `versions/${prev}`,
      leftoverTemps: [],
    });

    const recordPath = join(backupFailRoot, 'install.json');
    // ps1-encoding: not-ps1 previous version JSON
    writeFileSync(recordPath, JSON.stringify({ versionDir: `versions/${prev}` }));
    assert.throws(() => installDevBuild(backupFailRoot, 'bbbbbbbbbbbb', {
      installRoot: backupFailRoot,
      runInstaller: () => {
        relinkInstallCurrent(backupFailRoot, next, 'win32');
        // ps1-encoding: not-ps1 next version JSON
        writeFileSync(recordPath, JSON.stringify({ versionDir: `versions/${next}` }));
        return { status: 1, stderr: 'bootstrap failed' };
      },
      relinkCurrent: (name) => relinkInstallCurrent(backupFailRoot, name, 'win32', {
        renameSync: (from, to) => {
          if (String(from).includes('.current-dev-') && to === backupCurrent) throw new Error('EBUSY swap');
          renameSync(from, to);
        },
      }),
    }), /bootstrap failed.*복원 relink 실패.*EBUSY swap/);
    refusedRestore = {
      row: '복원 relink 실패 시 새 current와 install.json 일치',
      current: normalizeInstallLinkTarget(readlinkSync(backupCurrent), backupCurrent, 'win32'),
      recorded: JSON.parse(readFileSync(recordPath, 'utf8')).versionDir,
    };
    assert.deepEqual(refusedRestore, {
      row: '복원 relink 실패 시 새 current와 install.json 일치',
      current: 'versions/0.2.16-bbbbbbbbbbbb',
      recorded: 'versions/0.2.16-bbbbbbbbbbbb',
    });
  } finally {
    rmSync(backupFailRoot, { recursive: true, force: true });
  }

  // Row 3: «교체 후 백업 제거 EBUSY 시 current·install.json 성공 유지»
  const backupEbusyRoot = mkdtempSync(join(tmpdir(), 'win-self-update-backupebusy-'));
  let backupCleanupEbusyIsolated: {
    row: string;
    rollbackOk: boolean;
    currentTarget: string;
    installJsonVersionDir: string;
    cleanupFailureLogged: boolean;
    leftoverBackupPresent: boolean;
  };
  const originalDebugLog = debug.log.bind(debug);
  const cleanupEvents: Array<Record<string, unknown>> = [];
  debug.log = ((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'self-update' && event === 'relink-backup-cleanup-failed') cleanupEvents.push({ ...(data ?? {}) });
    return undefined;
  }) as typeof debug.log;
  try {
    const prev = '0.2.15-aaaaaaaaaaaa';
    const next = '0.2.16-bbbbbbbbbbbb';
    for (const ver of [prev, next]) {
      mkdirSync(join(backupEbusyRoot, 'versions', ver, 'node_modules', 'elanous', 'bin'), { recursive: true });
      // ps1-encoding: not-ps1 busy backup JavaScript CLI stub
      writeFileSync(join(backupEbusyRoot, 'versions', ver, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// entry\n');
    }
    const ebusyCurrent = join(backupEbusyRoot, 'current');
    createInstallDirSymlink(
      join('versions', next),
      ebusyCurrent,
      join(backupEbusyRoot, 'versions', next),
      platform(),
      { allowedRoot: join(backupEbusyRoot, 'versions') },
    );
    // ps1-encoding: not-ps1 busy backup install JSON
    writeFileSync(join(backupEbusyRoot, 'install.json'), JSON.stringify({
      version: '0.2.16',
      versionDir: `versions/${next}`,
      previous: `versions/${prev}`,
      commit: 'bbbbbbbbbbbb',
    }));
    const rolled = rollbackDevInstall({
      installRoot: backupEbusyRoot,
      relinkCurrent: (name) => relinkInstallCurrent(backupEbusyRoot, name, 'win32', {
        unlinkSync: ((p: string) => {
          if (p.includes('.current-prev-')) {
            const err = new Error('EBUSY: backup unlink locked') as NodeJS.ErrnoException;
            err.code = 'EBUSY';
            throw err;
          }
          unlinkSync(p);
        }) as typeof unlinkSync,
      }),
    });
    const installAfter = JSON.parse(readFileSync(join(backupEbusyRoot, 'install.json'), 'utf8')) as { versionDir?: string };
    backupCleanupEbusyIsolated = {
      row: '교체 후 백업 제거 EBUSY 시 current·install.json 성공 유지',
      rollbackOk: rolled.ok,
      currentTarget: normalizeInstallLinkTarget(readlinkSync(ebusyCurrent), ebusyCurrent, 'win32'),
      installJsonVersionDir: installAfter.versionDir ?? '',
      cleanupFailureLogged: cleanupEvents.length === 1 && cleanupEvents[0]?.code === 'EBUSY',
      leftoverBackupPresent: readdirSync(backupEbusyRoot).some((name) => name.startsWith('.current-prev-')),
    };
    assert.deepEqual(backupCleanupEbusyIsolated, {
      row: '교체 후 백업 제거 EBUSY 시 current·install.json 성공 유지',
      rollbackOk: true,
      currentTarget: `versions/${prev}`,
      installJsonVersionDir: `versions/${prev}`,
      cleanupFailureLogged: true,
      leftoverBackupPresent: true,
    });
  } finally {
    debug.log = originalDebugLog;
    rmSync(backupEbusyRoot, { recursive: true, force: true });
  }

  const counts = {
    total: TRIAGE_ROWS.length,
    productDefect: TRIAGE_ROWS.filter((row) => row.category === 'product-defect').length,
    testAssumption: TRIAGE_ROWS.filter((row) => row.category === 'test-assumption').length,
    posixOnly: TRIAGE_ROWS.filter((row) => row.category === 'posix-only').length,
  };
  assert.deepEqual(counts, { total: 25, productDefect: 9, testAssumption: 15, posixOnly: 1 });
  return { counts, heldBackslash, heldForward, siblingNotHeld, relinkWin32: 'ok', rows: [realDirCurrentRefused, backupFailureKeepsCurrent, backupCleanupEbusyIsolated, refusedRestore] };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-SELF-UPDATE-TESTS-WIN32',
  title: 'Windows self-update test triage (25 rows) and win32 product defect proof',
  async run(ctx) {
    ctx.recorder.event('win32.self-update.triage', await observe());
    return { ok: true };
  },
}];
