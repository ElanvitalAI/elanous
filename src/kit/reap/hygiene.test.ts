// MACROPHAGE-HYGIENE-MERGE (0.4.8 P2) — tests YAML policy loading, legacy cron/launchd
// retirement receipts (rc=0), maintenance-window gating, emergency tmp-gc, dirty worktree protection,
// and isolated test-universe disk/worktree cleanup receipts.
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerHandCommands } from '../hand-workspace/cli.js';
import { reclaimWorktrees } from './worktree-reclaim.js';
import {
  collectLinuxProcCwdPaths,
  computeNextWorktreeCursor,
  createFilesystemHygieneActuators,
  DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH,
  isExpiredScratchpadWorktree,
  isInMaintenanceWindow,
  loadMacrophageHygienePolicy,
  parseMacrophageHygienePolicy,
  retireAbsorbedLegacyTriggers,
  runMacrophageHygienePass,
  scanAndCleanGitWorktreesPaged,
  selectWorktreeScanPage,
} from './hygiene.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('MACROPHAGE-HYGIENE-MERGE — unified YAML policy, trigger retirement & test-universe cleanup', () => {
  test('loads canonical graphs/policies/macrophage-hygiene.yaml absorbing all 4 legacy tracks', () => {
    const policy = loadMacrophageHygienePolicy();
    expect(policy.version).toBe(1);
    expect(policy.absorbedTriggers.map((t) => t.id)).toEqual([
      'tmp-gc',
      'wt-hygiene',
      'host-orphan-pty',
      'host-gc',
    ]);
    expect(policy.hostOrphanPty.delegateTo).toBe('kit:reap');
    expect(policy.wtHygiene.requireClean).toBe(true);
  });

  test('retireAbsorbedLegacyTriggers produces rc=0 retirement receipt for all 4 legacy cron/launchd entries', () => {
    const policy = loadMacrophageHygienePolicy();
    const retiredCron: string[] = [];
    const retiredLaunchd: string[] = [];

    const receipt = retireAbsorbedLegacyTriggers(
      {
        cronLines: [
          '0 * * * * /usr/local/bin/tmp-gc.sh --self',
          '30 3 * * * /usr/local/bin/wt-hygiene.sh',
          '0 4 * * * /usr/local/bin/host-gc.sh',
          '*/5 * * * * eln loop trigger tick',
        ],
        launchdLabels: [
          'com.elanous.host-orphan-pty-sweep',
          'com.elanous.nexus-daemon',
        ],
      },
      policy,
      {
        retireCronLine: (line) => {
          retiredCron.push(line);
          return 0;
        },
        bootoutLaunchd: (label) => {
          retiredLaunchd.push(label);
          return 0;
        },
      },
    );

    expect(receipt.ok).toBe(true);
    expect(receipt.remainingActive).toBe(0);
    expect(receipt.retired.map((r) => `${r.triggerId}:${r.kind}:rc=${r.rc}`)).toEqual([
      'tmp-gc:cron:rc=0',
      'wt-hygiene:cron:rc=0',
      'host-gc:cron:rc=0',
      'host-orphan-pty:launchd:rc=0',
    ]);
    expect(retiredCron.length).toBe(3); // 출처: absorbed cron tracks tmp-gc, wt-hygiene, host-gc
    expect(retiredLaunchd).toEqual(['com.elanous.host-orphan-pty-sweep']);
  });

  test('maintenance window cleanup removes stale tmp/cache/clean-worktrees, spares dirty worktrees, and reaps orphan PTYs', () => {
    const policy = loadMacrophageHygienePolicy();
    const root = mkdtempSync(join(tmpdir(), 'macrophage-hygiene-u-'));
    temps.push(root);

    const staleTmp = join(root, 'tmp-stale');
    const freshTmp = join(root, 'tmp-fresh');
    const staleCleanWt = join(root, 'wt-clean-old');
    const staleDirtyWt = join(root, 'wt-dirty-old');
    const staleCache = join(root, 'cache-old');
    for (const dir of [staleTmp, freshTmp, staleCleanWt, staleDirtyWt, staleCache]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'file.txt'), 'sample', 'utf8');
    }

    const reaped: number[] = [];
    const actuators = createFilesystemHygieneActuators((cand) => {
      reaped.push(cand.pid);
      return true;
    });

    const inWindowNow = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.startHourUtc + 1, 0));
    expect(isInMaintenanceWindow(inWindowNow, policy)).toBe(true);

    const receipt = runMacrophageHygienePass(
      {
        now: inWindowNow,
        diskUsedPct: policy.tmpGc.maxDiskUsedPct - 10,
        tmpEntries: [
          { path: staleTmp, ageHours: policy.tmpGc.staleAgeHours + 4, bytes: 2048 },
          { path: freshTmp, ageHours: 1, bytes: 512 },
        ],
        worktrees: [
          { path: staleCleanWt, branch: 'feat/old-clean', clean: true, ageDays: policy.wtHygiene.staleDays + 2, underAllowedRoot: true },
          { path: staleDirtyWt, branch: 'feat/old-dirty', clean: false, ageDays: policy.wtHygiene.staleDays + 5, underAllowedRoot: true },
        ],
        ptyCandidates: [
          { pid: 41001, ppid: 1, state: 'S', executable: 'zsh', ageHours: policy.hostOrphanPty.orphanShellMinAgeHours + 1, command: 'zsh -i' },
          { pid: 41002, ppid: 500, state: 'Z', executable: 'bun', ageHours: policy.hostOrphanPty.zombieMinAgeHours + 2, command: 'bun <defunct>' },
          { pid: 41003, ppid: 500, state: 'S', executable: 'zsh', ageHours: 1, command: 'zsh active' },
        ],
        hostGcEntries: [
          { path: staleCache, ageDays: policy.hostGc.staleCacheDays + 3, bytes: 4096 },
        ],
      },
      policy,
      actuators,
    );

    expect(receipt.inMaintenanceWindow).toBe(true);
    expect(receipt.tmpGcRemoved).toEqual([staleTmp]);
    expect(receipt.prunedWorktrees).toEqual([staleCleanWt]);
    expect(receipt.skippedDirtyWorktrees).toEqual([staleDirtyWt]);
    expect(receipt.reapedPids).toEqual([41002, 41001]);
    expect(receipt.hostGcRemoved).toEqual([staleCache]);
    expect(receipt.freedBytes).toBe(2048 + 4096);
    expect(receipt.deferredTracks).toEqual([]);

    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(freshTmp)).toBe(true);
    expect(existsSync(staleCleanWt)).toBe(false);
    expect(existsSync(staleDirtyWt)).toBe(true);
    expect(existsSync(staleCache)).toBe(false);
  });

  test('outside maintenance window: defers wt-hygiene and host-gc, but triggers emergency tmp-gc on disk breach', () => {
    const policy = loadMacrophageHygienePolicy();
    const root = mkdtempSync(join(tmpdir(), 'macrophage-emerg-'));
    temps.push(root);

    const staleTmp = join(root, 'tmp-breach');
    const staleWt = join(root, 'wt-deferred');
    mkdirSync(staleTmp, { recursive: true });
    mkdirSync(staleWt, { recursive: true });

    const outOfWindowNow = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.endHourUtc + 6, 0));
    expect(isInMaintenanceWindow(outOfWindowNow, policy)).toBe(false);

    const receipt = runMacrophageHygienePass(
      {
        now: outOfWindowNow,
        diskUsedPct: policy.tmpGc.maxDiskUsedPct + 5,
        tmpEntries: [{ path: staleTmp, ageHours: policy.tmpGc.staleAgeHours + 2, bytes: 1024 }],
        worktrees: [{ path: staleWt, branch: 'feat/old', clean: true, ageDays: policy.wtHygiene.staleDays + 1, underAllowedRoot: true }],
        ptyCandidates: [],
        hostGcEntries: [],
      },
      policy,
      createFilesystemHygieneActuators(() => true),
    );

    expect(receipt.inMaintenanceWindow).toBe(false);
    expect(receipt.emergencyTmpGcTriggered).toBe(true);
    expect(receipt.tmpGcRemoved).toEqual([staleTmp]);
    expect(receipt.prunedWorktrees).toEqual([]);
    expect(receipt.deferredTracks).toEqual(['wt-hygiene', 'host-gc']);
    expect(existsSync(staleTmp)).toBe(false);
    expect(existsSync(staleWt)).toBe(true);
  });

  test('CRON-WT-HYGIENE-PAGE-BOUND: skips expired scratchpads and paginates scan cursor across ticks', () => {
    const rawPolicyYaml = readFileSync(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, 'utf8');
    const basePolicy = parseMacrophageHygienePolicy(rawPolicyYaml);
    expect(basePolicy.wtHygiene.skipExpiredScratchpads).toBe(true);
    expect(typeof basePolicy.wtHygiene.maxScanPerTick).toBe('number');

    const policy = parseMacrophageHygienePolicy(
      rawPolicyYaml.replace('max_scan_per_tick: 150', 'max_scan_per_tick: 2'),
    );

    const expiredScratch = '/tmp/session-1/scratchpad/wt-old';
    const freshScratch = '/tmp/session-2/scratchpad/wt-fresh';
    expect(isExpiredScratchpadWorktree(expiredScratch, (policy.wtHygiene.scratchpadExpiryHours + 2) / 24, policy)).toBe(true);
    expect(isExpiredScratchpadWorktree(freshScratch, (policy.wtHygiene.scratchpadExpiryHours - 6) / 24, policy)).toBe(false);

    const pruned: string[] = [];
    const actuators = {
      removePath: () => false,
      pruneWorktree: (p: string) => { pruned.push(p); return true; },
      reapExactPid: () => false,
    };
    const inWindowNow = new Date(Date.UTC(2026, 11, 1, policy.maintenanceWindow.startHourUtc + 1, 0));
    const entries = [
      { path: expiredScratch, branch: 'feat/scratch-old', clean: true, ageDays: (policy.wtHygiene.scratchpadExpiryHours + 4) / 24, underAllowedRoot: true },
      { path: '/tmp/wt-a', branch: 'feat/a', clean: true, ageDays: policy.wtHygiene.staleDays + 1, underAllowedRoot: true },
      { path: '/tmp/wt-b', branch: 'feat/b', clean: true, ageDays: policy.wtHygiene.staleDays + 2, underAllowedRoot: true },
      { path: '/tmp/wt-c', branch: 'feat/c', clean: true, ageDays: policy.wtHygiene.staleDays + 3, underAllowedRoot: true },
      { path: freshScratch, branch: 'feat/scratch-fresh', clean: true, ageDays: 0.5, underAllowedRoot: true },
    ];

    // When entries remain unpruned (e.g. dirty worktrees), cursor advances across all pages; pruned entries adjust shift left cleanly.
    const dirtyEntries = entries.map((e) => ({ ...e, clean: false }));
    const pass1 = runMacrophageHygienePass(
      { now: inWindowNow, diskUsedPct: 10, tmpEntries: [], worktrees: dirtyEntries, worktreeScanCursor: 0, ptyCandidates: [], hostGcEntries: [] },
      policy,
      actuators,
    );
    expect(pass1.worktreeScan).toEqual({
      total: 5,
      skippedExpiredScratchpads: 1,
      eligible: 4,
      scanned: 2,
      cursorStart: 0,
      cursorNext: 2,
      pageCapped: true,
    });
    expect(pass1.skippedDirtyWorktrees).toEqual(['/tmp/wt-b', '/tmp/wt-a']);

    const pass2 = runMacrophageHygienePass(
      { now: inWindowNow, diskUsedPct: 10, tmpEntries: [], worktrees: dirtyEntries, worktreeScanCursor: pass1.worktreeScan.cursorNext, ptyCandidates: [], hostGcEntries: [] },
      policy,
      actuators,
    );
    expect(pass2.worktreeScan).toEqual({
      total: 5,
      skippedExpiredScratchpads: 1,
      eligible: 4,
      scanned: 2,
      cursorStart: 2,
      cursorNext: 0,
      pageCapped: true,
    });
    expect(pass2.skippedDirtyWorktrees).toEqual(['/tmp/wt-c']);

    // Clean worktree pruning runs up to maxPrunePerTick per page.
    const cleanPass = runMacrophageHygienePass(
      { now: inWindowNow, diskUsedPct: 10, tmpEntries: [], worktrees: entries, worktreeScanCursor: 0, ptyCandidates: [], hostGcEntries: [] },
      policy,
      actuators,
    );
    expect(cleanPass.prunedWorktrees).toEqual(['/tmp/wt-b', '/tmp/wt-a']);
    expect(pruned).toEqual(['/tmp/wt-b', '/tmp/wt-a']);

    // Cursor file persistence across consecutive runMacrophageHygienePass calls without explicit cursor override.
    const cursorRoot = mkdtempSync(join(tmpdir(), 'wt-pass-cursor-'));
    temps.push(cursorRoot);
    const passCursorFile = join(cursorRoot, 'cursor.json');
    const c1 = runMacrophageHygienePass(
      { now: inWindowNow, diskUsedPct: 10, tmpEntries: [], worktrees: dirtyEntries, worktreeCursorFile: passCursorFile, ptyCandidates: [], hostGcEntries: [] },
      policy,
      actuators,
    );
    const c2 = runMacrophageHygienePass(
      { now: inWindowNow, diskUsedPct: 10, tmpEntries: [], worktrees: dirtyEntries, worktreeCursorFile: passCursorFile, ptyCandidates: [], hostGcEntries: [] },
      policy,
      actuators,
    );
    expect([c1.worktreeScan.cursorStart, c1.worktreeScan.cursorNext]).toEqual([0, 2]);
    expect([c2.worktreeScan.cursorStart, c2.worktreeScan.cursorNext]).toEqual([2, 0]);

    // Wrap-around shift math: 5 entries, start 4, scan 2 -> [4, 0], remove index 0 -> next unscanned is new index 0 (NOT 1).
    expect(computeNextWorktreeCursor(5, 4, 2, [0], true)).toBe(0);
    expect(computeNextWorktreeCursor(5, 4, 2, [4], true)).toBe(1);
    expect(selectWorktreeScanPage(['a', 'b', 'c'], 5, 2).cursorStart).toBe(2);
  });

  test('scanAndCleanGitWorktreesPaged skips expired scratchpads, persists cursor, preserves ignored/busy/open-PR worktrees, and fails closed', () => {
    const policy = parseMacrophageHygienePolicy(
      readFileSync(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH, 'utf8')
        .replace('stale_days: 14', 'stale_days: 1')
        .replace('scratchpad_expiry_hours: 48', 'scratchpad_expiry_hours: 12')
        .replace('max_scan_per_tick: 150', 'max_scan_per_tick: 1'),
    );
    const rawRoot = mkdtempSync(join(tmpdir(), 'wt-hygiene-git-'));
    temps.push(rawRoot);
    const root = realpathSync(rawRoot);
    const repo = join(root, 'repo');
    const wtClean1 = join(root, 'wt-clean-1');
    const wtIgnored = join(root, 'wt-ignored');
    const wtOpenPr = join(root, 'wt-open-pr');
    const wtBusy = join(root, 'wt-busy');
    const wtExpiredScratch = join(root, 'session-x', 'scratchpad', 'wt-old');
    const cursorFile = join(root, 'state', 'cursor.json');

    mkdirSync(repo, { recursive: true });
    mkdirSync(join(root, 'session-x', 'scratchpad'), { recursive: true });
    const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.test']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(repo, '.gitignore'), '*.artifact\n', 'utf8');
    writeFileSync(join(repo, 'README.md'), 'hi\n', 'utf8');
    git(['add', '.gitignore', 'README.md']);
    git(['commit', '-m', 'init']);
    // Fake remote branch tip matching HEAD so worktrees have 0 unpushed commits.
    const headSha = git(['rev-parse', 'HEAD']).trim();
    git(['update-ref', 'refs/remotes/origin/main', headSha]);

    git(['worktree', 'add', '-b', 'feat/c1', wtClean1, 'HEAD']);
    git(['worktree', 'add', '-b', 'feat/ignored', wtIgnored, 'HEAD']);
    writeFileSync(join(wtIgnored, 'local.artifact'), 'keep-me\n', 'utf8');
    git(['worktree', 'add', '-b', 'feat/open-pr', wtOpenPr, 'HEAD']);
    git(['worktree', 'add', '-b', 'feat/busy', wtBusy, 'HEAD']);
    git(['worktree', 'add', '-b', 'feat/scratch', wtExpiredScratch, 'HEAD']);

    const past = new Date(Date.now() - 48 * 3600_000);
    for (const dir of [wtClean1, wtIgnored, wtOpenPr, wtBusy, wtExpiredScratch]) {
      const gitdir = readFileSync(join(dir, '.git'), 'utf8').trim().replace(/^gitdir:\s*/, '');
      utimesSync(dir, past, past);
      utimesSync(join(gitdir, 'HEAD'), past, past);
      utimesSync(join(gitdir, 'index'), past, past);
    }

    // Fail-closed: git worktree list failure must throw without running prune or mutating cursor.
    let pruneCalled = false;
    expect(() => scanAndCleanGitWorktreesPaged(
      { repoPath: repo, policy, cursorFile, apply: true, openHeads: new Set(), busyPaths: [] },
      {
        runGit: (args) => {
          if (args.includes('prune')) pruneCalled = true;
          return { status: 128, stdout: '', stderr: 'not a git repository' };
        },
        pathExists: () => true,
        statMtimeMs: () => Date.now(),
        readText: () => null,
        now: () => new Date(),
      },
    )).toThrow('git worktree list failed');
    expect(pruneCalled).toBe(false);
    expect(existsSync(cursorFile)).toBe(false);

    // Fail-closed: --apply refuses removal when openHeads or busyPaths cannot be verified.
    expect(() => scanAndCleanGitWorktreesPaged(
      { repoPath: repo, policy, cursorFile, apply: true },
      {
        runGit: (args, cwd) => ({ status: 0, stdout: execFileSync('git', args, { cwd, encoding: 'utf8' }), stderr: '' }),
        pathExists: (p) => existsSync(p),
        statMtimeMs: () => null,
        readText: () => null,
        resolveOpenHeads: () => { throw new Error('gh offline'); },
        resolveBusyPaths: () => [],
        now: () => new Date(),
      },
    )).toThrow('fail-closed');

    // Protection & rotating paging across 4 eligible candidates: wtBusy -> wtClean1 (removed) -> wtIgnored (kept via --ignored) -> wtOpenPr.
    const sharedOpenHeads = new Set(['feat/open-pr']);
    const sharedBusy = [wtBusy];
    const r1 = scanAndCleanGitWorktreesPaged({
      repoPath: repo, policy, cursorFile, apply: true, openHeads: sharedOpenHeads, busyPaths: sharedBusy,
    });
    expect(r1.totalRegistered).toBe(5);
    expect(r1.skippedExpiredScratchpads).toBe(1);
    expect(r1.candidateCount).toBe(4);
    expect(r1.scannedCount).toBe(1);
    expect(r1.pageCapped).toBe(true);
    expect(r1.removed).toEqual([]);
    expect(r1.skipped).toEqual({ 'expired-scratchpad': 1, busy: 1 });
    expect(r1.protection).toEqual({ openHeadsVerified: true, busyPathsVerified: true, openHeadCount: 1, busyEntryCount: 1 });

    const r2 = scanAndCleanGitWorktreesPaged({
      repoPath: repo, policy, cursorFile, apply: true, openHeads: sharedOpenHeads, busyPaths: sharedBusy,
    });
    expect(r2.removed).toEqual([wtClean1]);
    expect(existsSync(wtClean1)).toBe(false);
    expect(existsSync(wtExpiredScratch)).toBe(true);

    const r3 = scanAndCleanGitWorktreesPaged({
      repoPath: repo, policy, cursorFile, apply: true, openHeads: sharedOpenHeads, busyPaths: sharedBusy,
    });
    expect(r3.removed).toEqual([]);
    expect(r3.skipped.dirty).toBe(1);
    expect(existsSync(wtIgnored)).toBe(true);

    const r4 = scanAndCleanGitWorktreesPaged({
      repoPath: repo, policy, cursorFile, apply: true, openHeads: sharedOpenHeads, busyPaths: sharedBusy,
    });
    expect(r4.removed).toEqual([]);
    expect(r4.skipped['open-pr-head']).toBe(1);
    expect(existsSync(wtOpenPr)).toBe(true);
    expect(existsSync(wtBusy)).toBe(true);

    // Fail-closed: unwritable cursor path surfaces an error instead of resetting silently to page 0.
    const blockerFile = join(root, 'cursor-blocker-file');
    writeFileSync(blockerFile, 'not-a-dir', 'utf8');
    expect(() => scanAndCleanGitWorktreesPaged({
      repoPath: repo,
      policy,
      cursorFile: join(blockerFile, 'cursor.json'),
      openHeads: sharedOpenHeads,
      busyPaths: sharedBusy,
    })).toThrow('cannot persist cursor file');
  });

  test('CLI rejects invalid --scan-cap and passes valid --scan-cap end-to-end via Commander', async () => {
    const rawRoot = mkdtempSync(join(tmpdir(), 'wt-cli-smoke-'));
    temps.push(rawRoot);
    const root = realpathSync(rawRoot);
    const repo = join(root, 'repo');
    const wt1 = join(root, 'wt-1');
    const wt2 = join(root, 'wt-2');
    const emptyFile = join(root, 'empty.txt');
    const cursorFile = join(root, 'cursor.json');
    mkdirSync(repo, { recursive: true });
    writeFileSync(emptyFile, '', 'utf8');
    const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, encoding: 'utf8' });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.test']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(repo, 'README.md'), 'hi\n', 'utf8');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    git(['worktree', 'add', '-b', 'feat/1', wt1, 'HEAD']);
    git(['worktree', 'add', '-b', 'feat/2', wt2, 'HEAD']);
    const staleDate = new Date(Date.now() - 20 * 24 * 3600_000);
    for (const dir of [wt1, wt2]) {
      const gitdir = readFileSync(join(dir, '.git'), 'utf8').trim().replace(/^gitdir:\s*/, '');
      utimesSync(dir, staleDate, staleDate);
      utimesSync(join(gitdir, 'HEAD'), staleDate, staleDate);
      utimesSync(join(gitdir, 'index'), staleDate, staleDate);
    }

    const stderrChunks: string[] = [];
    const stdoutChunks: string[] = [];
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origExitCode = process.exitCode;
    process.stderr.write = ((chunk: unknown) => { stderrChunks.push(String(chunk)); return true; }) as typeof process.stderr.write;
    process.stdout.write = ((chunk: unknown) => { stdoutChunks.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      for (const bad of ['0', '-2', '1.5', 'abc']) {
        process.exitCode = 0;
        const prog = new Command();
        registerHandCommands(prog);
        await prog.parseAsync(['node', 'eln', 'hand', 'workspace', 'wt-hygiene', '--scan-cap', bad]);
        expect(process.exitCode).toBe(1);
      }
      expect(stderrChunks.join('')).toContain('positive integer');

      process.exitCode = 0;
      const bypassProg = new Command();
      registerHandCommands(bypassProg);
      await bypassProg.parseAsync([
        'node', 'eln', 'hand', 'workspace', 'wt-hygiene', '--apply', '--heads-file', emptyFile,
      ]);
      expect(process.exitCode).toBe(1);
      expect(stderrChunks.join('')).toContain('requires live open-PR and active-cwd verification');

    // Linux /proc/<pid>/cwd verification: skips only truly exited processes; fails closed on living PIDs with unreadable cwd.
    expect(collectLinuxProcCwdPaths({
      listProc: () => ['101', '999', 'self'],
      readLink: (p) => {
        if (p === '/proc/101/cwd') return '/tmp/wt-live';
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      pathExists: () => false,
      pidAlive: () => false,
    })).toEqual(['/tmp/wt-live']);

    expect(() => collectLinuxProcCwdPaths({
      listProc: () => ['202'],
      readLink: () => { throw Object.assign(new Error('ENOENT: thread-group leader exited'), { code: 'ENOENT' }); },
      pathExists: (p) => p === '/proc/202',
      pidAlive: () => true,
    })).toThrow('cannot inspect /proc/202/cwd');

    expect(() => collectLinuxProcCwdPaths({
      listProc: () => ['303'],
      readLink: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
      pathExists: () => false,
      pidAlive: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
    })).toThrow('EPERM');

      process.exitCode = 0;
      const validProg = new Command();
      registerHandCommands(validProg);
      await validProg.parseAsync([
        'node', 'eln', 'hand', 'workspace', 'wt-hygiene',
        '--repo', repo, '--cursor-file', cursorFile, '--scan-cap', '1',
        '--heads-file', emptyFile, '--busy-file', emptyFile, '--json',
      ]);
      expect(process.exitCode).toBe(0);
      const parsed = JSON.parse(stdoutChunks.join('').trim()) as { totalRegistered: number; candidateCount: number; scannedCount: number; pageCapped: boolean };
      expect(parsed.totalRegistered).toBe(2);
      expect(parsed.candidateCount).toBe(2);
      expect(parsed.scannedCount).toBe(1);
      expect(parsed.pageCapped).toBe(true);
    } finally {
      process.stderr.write = origStderrWrite;
      process.stdout.write = origStdoutWrite;
      process.exitCode = origExitCode ?? 0;
    }
  });
});

test('source clone reaps an old producer checkout after preserving its detached commit', () => {
  // The rule takes no checkout that is reached through a link, and on a Mac the temporary folder is behind one: the real path is named.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'source-reap-red-')));
  temps.push(root);
  const repo = join(root, 'repo');
  const tree = join(root, 'tmp-op-old');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
  git(root, 'init', '--quiet', repo);
  git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '--allow-empty', '-m', 'main');
  git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(repo, 'worktree', 'add', '--quiet', '--detach', tree);
  writeFileSync(join(tree, 'work'), 'recover me');
  git(tree, 'add', 'work');
  git(tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--quiet', '-m', 'unmerged work');
  const head = git(tree, 'rev-parse', 'HEAD');
  const nowMs = Date.now() + 25 * 3_600_000;
  const run = reclaimWorktrees({
    repoGit: repo, originMain: 'refs/remotes/origin/main', stateRoot: root, apply: true, nowMs,
    policy: { minAgeH: 24, maxPerRun: 10, keepPrefixes: [], countMax: 10 },
    cwds: () => [],
    source: { home: root, pathPatterns: ['tmp-op-*'], openHeads: new Set(), salvageDir: 'salvage', gitTimeoutMs: 10_000 },
  });
  expect(run.removed).toEqual([root + '/tmp-op-old']);
  expect(existsSync(tree)).toBe(false);
  expect(run.salvaged?.[0]?.head).toBe(head);
  expect(git(repo, 'bundle', 'list-heads', run.salvaged![0]!.bundle)).toBe(head + ' HEAD');
});
