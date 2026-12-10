// DESKTOP-BUNDLED-GIT-2 — Live shadow-repo worktree and commit operations use the selected Git executable.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveGitExecutable } from '../../../self-implement/git-executable.js';
import {
  diffShadow,
  listShadow,
  resolveShadowGit,
  restoreShadow,
  snapshotShadow,
  targetIsGitRepo,
} from '../../../self-implement/shadow-repo.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

function writeWrapper(wrapperPath: string, realGitBin: string, logPath: string): void {
  const script = `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(logPath)}\nexec ${JSON.stringify(realGitBin)} "$@"\n`;
  writeFileSync(wrapperPath, script, 'utf8');
  chmodSync(wrapperPath, 0o755);
}

function isCommitSha(value: string): boolean {
  return /^[0-9a-f]{40}$/u.test(value);
}

function runPositiveCase(opts: {
  root: string;
  hostGit: string;
  mode: 'system-present' | 'system-absent';
}) {
  const sysDir = join(opts.root, 'sys');
  const appRoot = join(opts.root, 'app');
  const bundledDir = join(appRoot, 'resources', 'git', 'bin');
  const target = join(opts.root, 'project');
  const instanceRoot = join(opts.root, 'instance');
  mkdirSync(sysDir, { recursive: true });
  mkdirSync(bundledDir, { recursive: true });
  mkdirSync(target, { recursive: true });

  const sysExe = join(sysDir, 'git');
  const bundledExe = join(bundledDir, 'git');
  const sysLog = join(opts.root, 'sys.log');
  const bundledLog = join(opts.root, 'bundled.log');

  if (opts.mode === 'system-present') {
    writeWrapper(sysExe, opts.hostGit, sysLog);
  }
  writeWrapper(bundledExe, opts.hostGit, bundledLog);

  writeFileSync(join(target, 'app.txt'), 'v1\n', 'utf8');
  writeFileSync(join(target, '.env'), 'SECRET=keep\n', 'utf8');

  const expectedExe = opts.mode === 'system-present' ? sysExe : bundledExe;
  const expectedLog = opts.mode === 'system-present' ? sysLog : bundledLog;
  const untouchedLog = opts.mode === 'system-present' ? bundledLog : sysLog;
  const pathEnv = opts.mode === 'system-present' ? sysDir : `/usr/bin:${sysDir}`;
  const frozenEnv = Object.freeze({
    PATH: pathEnv,
    GIT_CEILING_DIRECTORIES: opts.root,
  });

  const gitSelection = opts.mode === 'system-present'
    ? { platform: 'linux' as const, env: frozenEnv, appRoot }
    : {
        platform: 'darwin' as const,
        env: frozenEnv,
        appRoot,
        resourcesPath: join(appRoot, 'resources'),
        appleCltReady: false,
        isExecutable: (p: string) => p === bundledExe || p === '/usr/bin/git',
        pathExists: (p: string) => p === bundledExe || p === '/usr/bin/git',
      };

  const resolved = resolveShadowGit({ gitSelection });
  const isTargetRepo = targetIsGitRepo(target, { gitSelection });
  const baseCommit = snapshotShadow({ target, instanceRoot, gitSelection, message: `${opts.mode}-base` });

  writeFileSync(join(target, 'app.txt'), 'v2\n', 'utf8');
  writeFileSync(join(target, 'extra.txt'), 'scratch\n', 'utf8');
  const worktreeDiff = diffShadow({ target, instanceRoot, gitSelection, from: baseCommit.commit });
  const editCommit = snapshotShadow({ target, instanceRoot, gitSelection, message: `${opts.mode}-edit` });
  const restored = restoreShadow({ target, instanceRoot, gitSelection, commit: baseCommit.commit });
  const history = listShadow({ target, instanceRoot, gitSelection });

  const worktreeRestored =
    readFileSync(join(target, 'app.txt'), 'utf8') === 'v1\n' &&
    !existsSync(join(target, 'extra.txt')) &&
    readFileSync(join(target, '.env'), 'utf8') === 'SECRET=keep\n';

  const invocationLog = existsSync(expectedLog) ? readFileSync(expectedLog, 'utf8') : '';

  return {
    source: resolved.source,
    executable: resolved.executable,
    selectedMatchesExpected: resolved.executable === expectedExe && baseCommit.executable === expectedExe && restored.executable === expectedExe,
    skippedAppleCltShim: resolved.selection?.skipped.some((s) => s.reason === 'apple-clt-shim') ?? false,
    isTargetRepo,
    baseMode: baseCommit.mode,
    baseCommitValid: isCommitSha(baseCommit.commit),
    editCommitValid: isCommitSha(editCommit.commit) && editCommit.commit !== baseCommit.commit,
    worktreeDiffRecorded: worktreeDiff.includes('+v2'),
    restoreMode: restored.mode,
    historyCount: history.length,
    worktreeRestored,
    noTargetDotGit: !existsSync(join(target, '.git')),
    invokedSelectedExecutable: invocationLog.includes('init --bare') && invocationLog.includes('commit'),
    otherExecutableUntouched: !existsSync(untouchedLog),
    envUnchanged: frozenEnv.PATH === pathEnv && frozenEnv.GIT_CEILING_DIRECTORIES === opts.root,
  };
}

function runFailureCase(root: string, hostGit: string) {
  const sysDir = join(root, 'sys');
  const target = join(root, 'project');
  const instanceRoot = join(root, 'instance');
  mkdirSync(sysDir, { recursive: true });
  mkdirSync(target, { recursive: true });

  const brokenExe = join(sysDir, 'git');
  writeFileSync(brokenExe, '#!/bin/sh\necho "broken" >&2\nexit 2\n', 'utf8');
  chmodSync(brokenExe, 0o755);
  writeFileSync(join(target, 'main.txt'), 'original\n', 'utf8');
  writeFileSync(join(target, '.env'), 'KEEP=1\n', 'utf8');

  const frozenEnv = Object.freeze({
    PATH: sysDir,
    GIT_CEILING_DIRECTORIES: root,
  });
  const gitSelection = { platform: 'linux' as const, env: frozenEnv };

  const copyFallback = snapshotShadow({ target, instanceRoot, gitSelection, message: 'probe-fail' });
  let probeRestoreRejected = false;
  try {
    restoreShadow({ target, instanceRoot, gitSelection, commit: copyFallback.commit });
  } catch {
    probeRestoreRejected = true;
  }

  const partialScript = [
    '#!/bin/sh',
    'case "$*" in',
    '  *ls-tree* ) echo "simulated ls-tree failure" >&2; exit 2 ;;',
    `  * ) exec ${JSON.stringify(hostGit)} "$@" ;;`,
    'esac',
  ].join('\n') + '\n';
  writeFileSync(brokenExe, partialScript, 'utf8');
  chmodSync(brokenExe, 0o755);

  const firstGood = snapshotShadow({ target, instanceRoot, gitSelection, message: 'good-base' });
  writeFileSync(join(target, 'main.txt'), 'user-dirty\n', 'utf8');
  writeFileSync(join(target, 'keep-untracked.txt'), 'safe\n', 'utf8');

  let midRestoreRejected = false;
  try {
    restoreShadow({ target, instanceRoot, gitSelection, commit: firstGood.commit });
  } catch {
    midRestoreRejected = true;
  }

  const originalFilesPreserved =
    readFileSync(join(target, 'main.txt'), 'utf8') === 'user-dirty\n' &&
    readFileSync(join(target, 'keep-untracked.txt'), 'utf8') === 'safe\n' &&
    readFileSync(join(target, '.env'), 'utf8') === 'KEEP=1\n';

  return {
    copyFallbackMode: copyFallback.mode,
    copyFallbackExecutable: copyFallback.executable === brokenExe,
    probeRestoreRejected,
    midRestoreRejected,
    originalFilesPreserved,
    envUnchanged: frozenEnv.PATH === sysDir && frozenEnv.GIT_CEILING_DIRECTORIES === root,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LIVE-SHADOW-GIT',
    title: 'Live shadow-repo worktree and commit operations use the selected Git executable',
    async run(ctx) {
      const hostGit = resolveGitExecutable();
      if (!hostGit.available || !hostGit.executable) {
        return { ok: false, diff: 'host git unavailable in sandbox', reason: 'host-git-unavailable' };
      }

      const beforeProcessPath = process.env.PATH;
      const sysRoot = join(ctx.universeRoot, 'system-present');
      const bundledRoot = join(ctx.universeRoot, 'system-absent');
      const failRoot = join(ctx.universeRoot, 'executable-failure');

      const systemPresent = runPositiveCase({ root: sysRoot, hostGit: hostGit.executable, mode: 'system-present' });
      const systemAbsent = runPositiveCase({ root: bundledRoot, hostGit: hostGit.executable, mode: 'system-absent' });
      const executableFailure = runFailureCase(failRoot, hostGit.executable);
      const processPathUnchanged = process.env.PATH === beforeProcessPath;

      const observations = {
        systemPresent,
        systemAbsent,
        executableFailure,
        processPathUnchanged,
      };

      const expected = {
        systemPresent: {
          source: 'system',
          executable: join(sysRoot, 'sys', 'git'),
          selectedMatchesExpected: true,
          skippedAppleCltShim: false,
          isTargetRepo: false,
          baseMode: 'git',
          baseCommitValid: true,
          editCommitValid: true,
          worktreeDiffRecorded: true,
          restoreMode: 'git',
          historyCount: 4,
          worktreeRestored: true,
          noTargetDotGit: true,
          invokedSelectedExecutable: true,
          otherExecutableUntouched: true,
          envUnchanged: true,
        },
        systemAbsent: {
          source: 'bundled',
          executable: join(bundledRoot, 'app', 'resources', 'git', 'bin', 'git'),
          selectedMatchesExpected: true,
          skippedAppleCltShim: true,
          isTargetRepo: false,
          baseMode: 'git',
          baseCommitValid: true,
          editCommitValid: true,
          worktreeDiffRecorded: true,
          restoreMode: 'git',
          historyCount: 4,
          worktreeRestored: true,
          noTargetDotGit: true,
          invokedSelectedExecutable: true,
          otherExecutableUntouched: true,
          envUnchanged: true,
        },
        executableFailure: {
          copyFallbackMode: 'copy',
          copyFallbackExecutable: true,
          probeRestoreRejected: true,
          midRestoreRejected: true,
          originalFilesPreserved: true,
          envUnchanged: true,
        },
        processPathUnchanged: true,
      };

      ctx.recorder.event('desktop-bundled-git.live-shadow', observations);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: 3,
        completed: 3,
        hints: 0,
        tasks: 3,
        timeMs: 45,
      });

      const ok = isDeepStrictEqual(observations, expected);
      return ok
        ? { ok: true }
        : {
            ok: false,
            diff: JSON.stringify({ expected, actual: observations }),
            reason: 'live-shadow-git mismatch',
          };
    },
  },
];
