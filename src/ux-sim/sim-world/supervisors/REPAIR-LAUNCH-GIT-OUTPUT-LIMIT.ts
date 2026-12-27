import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FleetConductorPolicy } from '../../../kit/fleet-conductor/index.js';
import { sendRepairBundle } from '../../../worker/spot-repair.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('/usr/bin/git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim();

const sq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

const scenes = [
  'synthetic',
  'repository',
  'two-mb-all-git',
  'unrelated-worker-head',
  'overflow-fetch',
  'overflow-base-fetch',
  'overflow-rev-parse',
  'overflow-rev-parse-main',
  'overflow-cat-file',
  'overflow-merge-base-base',
  'overflow-merge-base-worker',
  'overflow-bundle',
  'overflow-update-ref',
  'child-cap',
  'child-import-fail',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-LAUNCH-GIT-OUTPUT-LIMIT',
  title: 'Repair bundle launch verifies explicit git output limits and command-naming overflow errors',
  async run(ctx) {
    const originalPath = process.env.PATH;
    try {
      for (const scene of scenes) {
        const root = join(ctx.universeRoot, scene);
        const repo = join(root, 'repo');
        const remote = join(root, 'remote');
        const worker = join(root, 'worker');
        const bin = join(root, 'bin');
        const bundlePath = join(root, 'captured.bundle');
        const gitLogPath = join(root, 'git-calls.log');
        mkdirSync(repo, { recursive: true });
        mkdirSync(worker, { recursive: true });
        mkdirSync(bin, { recursive: true });

        git(worker, 'init', '-q');

        let shipRemote = repo;
        let head = '';
        let mainHead = '';
        let baseCommit: string | undefined;
        let workerHead: string | undefined;
        let viewBase: string | undefined;
        let expectedComparison: string | undefined;

        if (scene === 'two-mb-all-git' || scene === 'overflow-base-fetch') {
          mkdirSync(remote, { recursive: true });
          git(remote, 'init', '-q', '-b', 'main');
          git(remote, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
          git(remote, 'config', 'uploadpack.allowReachableSHA1InWant', 'true');
          git(remote, 'config', 'uploadpack.allowTipSHA1InWant', 'true');
          const rootMsg = join(root, 'root-msg');
          writeFileSync(rootMsg, 'root');
          git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', rootMsg);
          const rootCommit = git(remote, 'rev-parse', 'HEAD');
          git(remote, 'checkout', '-q', '-b', 'base-branch');
          const baseMsg = join(root, 'base-msg');
          writeFileSync(baseMsg, 'base-only');
          git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', baseMsg);
          baseCommit = git(remote, 'rev-parse', 'HEAD');
          git(remote, 'checkout', '-q', 'main');
          const mainMsg = join(root, 'main-msg');
          writeFileSync(mainMsg, 'main');
          git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', mainMsg);
          mainHead = git(remote, 'rev-parse', 'HEAD');
          git(remote, 'checkout', '-q', '-b', 'repair');
          const repairMsg = join(root, 'repair-msg');
          writeFileSync(repairMsg, 'repair');
          git(remote, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', repairMsg);
          head = git(remote, 'rev-parse', 'HEAD');
          git(remote, 'checkout', '-q', 'main');
          git(repo, 'init', '-q');
          shipRemote = remote;
          viewBase = baseCommit;
          if (scene === 'two-mb-all-git') {
            git(worker, 'fetch', '-q', remote, rootCommit);
            workerHead = rootCommit;
            expectedComparison = rootCommit;
          }
        } else {
          git(repo, 'init', '-q', '-b', 'main');
          const message = join(root, 'message');
          writeFileSync(message, scene === 'repository' ? 'x'.repeat(1_200_000) : 'base');
          git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', message);
          mainHead = git(repo, 'rev-parse', 'HEAD');
          if (scene === 'unrelated-worker-head' || scene === 'overflow-merge-base-base' || scene === 'overflow-merge-base-worker' || scene === 'overflow-cat-file') {
            git(repo, 'checkout', '-q', '-b', 'repair');
            const repairMsg = join(root, 'repair-msg');
            writeFileSync(repairMsg, 'repair');
            git(repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-F', repairMsg);
            head = git(repo, 'rev-parse', 'HEAD');
            git(repo, 'checkout', '-q', 'main');
          } else {
            git(repo, 'branch', 'repair');
            head = mainHead;
          }
          if (scene === 'repository') {
            const msgLen = git(repo, 'show', '-s', '--format=%B', head).length;
            assert.ok(msgLen > 1024 * 1024, `expected >1MiB commit message, observed ${msgLen}`);
          }
          if (scene === 'unrelated-worker-head') {
            viewBase = mainHead;
            expectedComparison = mainHead;
            workerHead = '0'.repeat(40);
          } else if (scene === 'overflow-cat-file' || scene === 'overflow-merge-base-base') {
            viewBase = mainHead;
          } else if (scene === 'overflow-merge-base-worker') {
            workerHead = mainHead;
          }
        }

        let gitHook = '';
        if (scene === 'repository') {
          gitHook = 'if [ "$3" = fetch ]; then /usr/bin/git "$1" "$2" show -s --format=%B HEAD >&2; fi';
        } else if (scene === 'synthetic') {
          gitHook = 'if [ "$3" = fetch ]; then /usr/bin/head -c 2097152 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'two-mb-all-git') {
          gitHook = `if [ "$1" = -C ] && [ "$2" = ${sq(repo)} ]; then printf '%s\\n' "$3" >> ${sq(gitLogPath)}; case "$3" in fetch|rev-parse|cat-file|merge-base|bundle|update-ref) /usr/bin/head -c 2097152 /dev/zero | /usr/bin/tr "\\0" x >&2 ;; esac; fi`;
        } else if (scene === 'unrelated-worker-head') {
          gitHook = 'if [ "$3" = cat-file ]; then /usr/bin/head -c 2097152 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'overflow-fetch') {
          gitHook = 'if [ "$3" = fetch ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'overflow-base-fetch') {
          gitHook = `if [ "$1" = -C ] && [ "$2" = ${sq(repo)} ] && [ "$3" = fetch ] && [ "$8" = ${sq(baseCommit!)} ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi`;
        } else if (scene === 'overflow-rev-parse') {
          gitHook = 'if [ "$3" = rev-parse ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x; exit 0; fi';
        } else if (scene === 'overflow-rev-parse-main') {
          gitHook = 'if [ "$3" = rev-parse ]; then case "$4" in *-main) /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2 ;; esac; fi';
        } else if (scene === 'overflow-cat-file') {
          gitHook = 'if [ "$3" = cat-file ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'overflow-merge-base-base' || scene === 'overflow-merge-base-worker') {
          gitHook = 'if [ "$3" = merge-base ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'overflow-bundle') {
          gitHook = 'if [ "$3" = bundle ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi';
        } else if (scene === 'overflow-update-ref') {
          gitHook = `if [ "$1" = -C ] && [ "$2" = ${sq(repo)} ] && [ "$3" = update-ref ]; then /usr/bin/head -c 18000000 /dev/zero | /usr/bin/tr "\\0" x >&2; fi`;
        }
        writeFileSync(join(bin, 'git'), `#!/bin/sh\n${gitHook}\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
        process.env.PATH = `${bin}:${originalPath ?? ''}`;

        const policy = { ship: { remote: shipRemote, timeoutSec: 30 } } as FleetConductorPolicy;
        let target: Awaited<ReturnType<typeof sendRepairBundle>> | undefined;
        let error = '';
        try {
          target = await sendRepairBundle(
            repo,
            1,
            () => ({ ...(viewBase ? { base: viewBase } : {}), branch: 'repair', head, state: 'OPEN', crossRepository: false }),
            policy,
            workerHead,
            (script) => {
              if (scene === 'child-cap') {
                const wrapped = `/usr/bin/head -c 131072 /dev/zero | /usr/bin/tr '\\0' y\n${script}`;
                return spawn('/bin/sh', ['-c', wrapped], { cwd: worker, stdio: 'pipe' });
              }
              if (scene === 'child-import-fail') {
                const wrapped = "cat >/dev/null\nprintf 'secret-import-stderr\\n' >&2\nexit 7";
                return spawn('/bin/sh', ['-c', wrapped], { cwd: worker, stdio: 'pipe' });
              }
              const wrapped = `tee "$CAPTURED_BUNDLE" | (\n${script}\n)`;
              return spawn('/bin/sh', ['-c', wrapped], {
                cwd: worker,
                stdio: 'pipe',
                env: { ...process.env, CAPTURED_BUNDLE: bundlePath },
              });
            },
          );
        } catch (err) {
          error = String(err);
        }

        if (scene.startsWith('overflow-')) {
          const expectedCmd = scene === 'overflow-fetch' || scene === 'overflow-base-fetch'
            ? 'git fetch output limit exceeded'
            : scene === 'overflow-rev-parse' || scene === 'overflow-rev-parse-main'
              ? 'git rev-parse output limit exceeded'
              : scene === 'overflow-cat-file'
                ? 'git cat-file output limit exceeded'
                : scene === 'overflow-merge-base-base' || scene === 'overflow-merge-base-worker'
                  ? 'git merge-base output limit exceeded'
                  : scene === 'overflow-bundle'
                    ? 'git bundle output limit exceeded'
                    : 'git update-ref output limit exceeded';
          assert.ok(error.includes(expectedCmd), `${scene}: expected error "${expectedCmd}", observed "${error}"`);
          assert.equal(error.includes(repo), false, `${scene}: error must not leak repo path`);
          assert.equal(error.includes(shipRemote), false, `${scene}: error must not leak remote path`);
          assert.equal(error.includes('xxxxx'), false, `${scene}: error must not leak raw overflow output`);
        } else if (scene === 'child-cap') {
          assert.ok(error.includes('exceeded 65536 bytes'), `${scene}: expected explicit 65536-byte cap error, observed "${error}"`);
        } else if (scene === 'child-import-fail') {
          assert.ok(error.includes('repair bundle import failed (exit 7)'), `${scene}: expected exit-code-only import failure, observed "${error}"`);
          assert.equal(error.includes('secret-import-stderr'), false, `${scene}: error must not leak child stderr`);
        } else {
          assert.equal(error, '', `${scene}: expected no error, observed "${error}"`);
          assert.equal(target?.head, head, `${scene}: expected target.head=${head}, observed ${target?.head}`);
          if (expectedComparison !== undefined) {
            assert.equal(target?.comparison, expectedComparison, `${scene}: expected target.comparison=${expectedComparison}, observed ${target?.comparison}`);
          }
          const bundleBytes = readFileSync(bundlePath);
          assert.ok(bundleBytes.length > 0, `${scene}: expected non-empty repair bundle`);
          const header = bundleBytes.subarray(0, 64).toString('utf8');
          assert.ok(
            header.startsWith('# v2 git bundle\n') || header.startsWith('# v3 git bundle\n'),
            `${scene}: expected git bundle header, observed ${JSON.stringify(header.slice(0, 32))}`,
          );
          const verify = spawnSync('/usr/bin/git', ['-C', worker, 'bundle', 'verify', bundlePath], { encoding: 'utf8' });
          const verifyOut = `${verify.stdout ?? ''}${verify.stderr ?? ''}`;
          assert.equal(verify.status, 0, `${scene}: expected bundle verify exit 0, observed ${verify.status} (${verifyOut.trim()})`);
          assert.ok(verifyOut.includes('is okay'), `${scene}: expected bundle verify "is okay", observed "${verifyOut.trim()}"`);
          assert.equal(git(worker, 'rev-parse', `refs/heads/capsule-base/${head}`), head);
          assert.equal(git(worker, 'rev-parse', 'refs/remotes/origin/main'), mainHead);
          if (scene === 'two-mb-all-git') {
            const calls = readFileSync(gitLogPath, 'utf8').trim().split('\n');
            for (const cmd of ['fetch', 'rev-parse', 'cat-file', 'merge-base', 'bundle', 'update-ref']) {
              assert.ok(calls.includes(cmd), `${scene}: expected git ${cmd} on repair-bundle path, observed ${calls.join(',')}`);
            }
          }
        }
      }
      ctx.recorder.event('repair.git-output-limit', { scenes: scenes.length, status: 'pass' });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`repair git output limit check failed: ${error instanceof Error ? error.message : String(error)}`, String(error));
    } finally {
      process.env.PATH = originalPath;
    }
  },
}];
