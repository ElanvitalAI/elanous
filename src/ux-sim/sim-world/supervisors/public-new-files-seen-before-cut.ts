// PUBLIC-NEW-FILES-SEEN-BEFORE-CUT — Cut preparation lists new public candidates and gates unreviewed src/rtcu and apps/desktop files
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGate } from '../../../../scripts/ci-typecheck-changed.js';
import { run as runPublicExport } from '../../../../scripts/public-export.js';
import { cutReleaseBranch } from '../../../../scripts/release-loop/cut-branch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PUBLIC-NEW-FILES-SEEN-BEFORE-CUT',
    title: 'Cut preparation lists new public candidates and gates unreviewed src/rtcu and apps/desktop files',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'public-new-files-'));
      const emptyRedactions = join(root, 'empty-redactions.tsv');
      writeFileSync(emptyRedactions, '');
      const prevRedactions = process.env.ELANOUS_EXPORT_REDACTIONS;
      process.env.ELANOUS_EXPORT_REDACTIONS = emptyRedactions;
      try {
      const remote = join(root, 'remote.git');
      const repo = join(root, 'repo');
      const git = (cwd: string, ...args: string[]) => {
        const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
        if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
        return res.stdout.trim();
      };
      const put = (path: string, content: string) => {
        mkdirSync(join(repo, path, '..'), { recursive: true });
        writeFileSync(join(repo, path), content);
      };
      const commit = (path: string, content: string) => {
        put(path, content);
        git(repo, 'add', path);
        git(repo, 'commit', '-q', '-m', path);
        return git(repo, 'rev-parse', 'HEAD');
      };
      const manifest = (reviewed: string[] = []) => [
        'include:',
        '  - src/**',
        '  - apps/desktop/**',
        'exclude: []',
        ...(reviewed.length ? ['reviewed:', ...reviewed.map((file) => `  - ${file}`)] : []),
        'replace: {}',
        '',
      ].join('\n');

      git(root, 'init', '--bare', '-q', remote);
      git(root, 'init', '-q', '-b', 'main', repo);
      git(repo, 'config', 'user.name', 'Sim');
      git(repo, 'config', 'user.email', 'sim@example.invalid');
      git(repo, 'config', 'core.hooksPath', join(root, 'no-hooks'));
      git(repo, 'remote', 'add', 'origin', remote);

      commit('package.json', '{"version":"0.4.34"}\n');
      const base = git(repo, 'rev-parse', 'HEAD');
      const prevMarker = commit('release/public-export-previous.json', JSON.stringify({ version: '0.4.33', files: ['package.json', 'src/existing.ts'] }));
      const existingFile = commit('src/existing.ts', 'export const existing = 1;\n');
      const initialManifest = commit('release/public-export.yaml', manifest());
      const newRtcu = commit('src/rtcu/new-hand.ts', 'export const newHand = 1;\n');
      const newDesktop = commit('apps/desktop/src/new-panel.ts', 'export const newPanel = 1;\n');
      const newOther = commit('src/other/new-helper.ts', 'export const newHelper = 1;\n');
      git(repo, 'push', '-q', '-u', 'origin', 'main');

      const logLines: string[] = [];
      const cutBefore = cutReleaseBranch({
        version: '0.4.34',
        base,
        pick: [prevMarker, existingFile, initialManifest, newRtcu, newDesktop, newOther],
        repoRoot: repo,
        log: (line) => logLines.push(line),
      });
      const outBefore = join(root, 'export-before');
      const rcBefore = runPublicExport(['--out', outBefore], repo, []);
      ctx.recorder.event('cut-before-review', {
        commit: cutBefore.commit,
        rcBefore,
        newPublicFiles: cutBefore.newPublicFiles,
      });
      if (rcBefore !== 0 || !cutBefore.commit) {
        return simWorldFailure('cut or export failed before review', JSON.stringify({ rcBefore, cutBefore }));
      }
      const listedBefore = new Map((cutBefore.newPublicFiles ?? []).map((entry) => [entry.path, entry]));
      if (
        listedBefore.get('src/rtcu/new-hand.ts')?.exported !== false
        || listedBefore.get('apps/desktop/src/new-panel.ts')?.exported !== false
        || listedBefore.get('src/other/new-helper.ts')?.exported !== true
      ) {
        return simWorldFailure('unreviewed new-files classification mismatch', JSON.stringify(cutBefore.newPublicFiles));
      }
      if (
        existsSync(join(outBefore, 'src/rtcu/new-hand.ts'))
        || existsSync(join(outBefore, 'apps/desktop/src/new-panel.ts'))
        || !existsSync(join(outBefore, 'src/other/new-helper.ts'))
      ) {
        return simWorldFailure('export before review did not match C1/W1', outBefore);
      }

      const reviewCommit = commit('release/public-export.yaml', manifest(['src/rtcu/new-hand.ts', 'apps/desktop/src/new-panel.ts']));
      git(repo, 'push', '-q', 'origin', 'main');
      const cutAfter = cutReleaseBranch({
        version: '0.4.34',
        base,
        pick: [reviewCommit],
        append: true,
        repoRoot: repo,
        log: () => {},
      });
      const outAfter = join(root, 'export-after');
      const rcAfter = runPublicExport(['--out', outAfter], repo, []);
      ctx.recorder.event('cut-after-review', {
        commit: cutAfter.commit,
        rcAfter,
        newPublicFiles: cutAfter.newPublicFiles,
      });
      const listedAfter = new Map((cutAfter.newPublicFiles ?? []).map((entry) => [entry.path, entry]));
      if (
        rcAfter !== 0
        || listedAfter.get('src/rtcu/new-hand.ts')?.exported !== true
        || listedAfter.get('apps/desktop/src/new-panel.ts')?.exported !== true
        || !existsSync(join(outAfter, 'src/rtcu/new-hand.ts'))
        || !existsSync(join(outAfter, 'apps/desktop/src/new-panel.ts'))
      ) {
        return simWorldFailure('reviewed files were not exported', JSON.stringify({ rcAfter, listedAfter: [...listedAfter] }));
      }

      const corruptCommit = commit('release/public-export-previous.json', '{corrupt');
      git(repo, 'push', '-q', 'origin', 'main');
      let corruptError = '';
      try {
        cutReleaseBranch({ version: '0.4.34', base, pick: [corruptCommit], append: true, repoRoot: repo, log: () => {} });
      } catch (error) {
        corruptError = error instanceof Error ? error.message : String(error);
      }
      if (!corruptError.includes('invalid previous release marker') || !corruptError.includes('release/public-export-previous.json')) {
        return simWorldFailure('corrupt previous release marker did not surface parse/read failure', corruptError || 'no error thrown');
      }

      git(repo, 'revert', '--no-edit', corruptCommit);
      git(repo, 'rm', '-q', 'release/public-export-previous.json');
      const unreadableCommit = commit('release/public-export-previous.json/unreadable.txt', 'dir-not-file\n');
      git(repo, 'push', '-q', 'origin', 'main');
      let unreadableError = '';
      try {
        cutReleaseBranch({ version: '0.4.34', base, pick: [unreadableCommit], append: true, repoRoot: repo, log: () => {} });
      } catch (error) {
        unreadableError = error instanceof Error ? error.message : String(error);
      }
      if (
        !unreadableError.includes('failed to read previous release marker')
        || !unreadableError.includes('release/public-export-previous.json')
        || !unreadableError.includes('EISDIR')
      ) {
        return simWorldFailure('unreadable previous release marker did not surface read failure', unreadableError || 'no error thrown');
      }

      commit('.gitignore', readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8'));
      mkdirSync(join(repo, 'node_modules', 'bun-types'), { recursive: true });
      let tempDesktopConfig: string | undefined;
      let statusDuringTsc = '';
      runGate({
        cwd: repo,
        changedTsFiles: () => new Set(['apps/desktop/src/new-panel.ts']),
        env: { ELANOUS_TSC_AFFECTED_ROOTS: '0' },
        resolveTscScript: () => '/fake/tsc',
        runTscCmd: (command) => {
          tempDesktopConfig = /-p (tsconfig\.gate-desktop\.[^ ]+\.json)/.exec(command)?.[1];
          statusDuringTsc = git(repo, 'status', '--porcelain');
          return { ran: true, out: '' };
        },
        log: () => {},
        warn: () => {},
        error: () => {},
        exit: (() => {}) as never,
      });
      const statusAfterTsc = git(repo, 'status', '--porcelain');
      if (!tempDesktopConfig || statusDuringTsc !== '' || statusAfterTsc !== '') {
        return simWorldFailure('temporary gate tsconfig left untracked files at repo root', JSON.stringify({ tempDesktopConfig, statusDuringTsc, statusAfterTsc }));
      }

      const ignoreCheck = spawnSync('git', ['check-ignore', '--no-index', 'tsconfig.gate-desktop.1.2.json', 'tsconfig.gate-source.1.2.json'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      if (ignoreCheck.status !== 0) {
        return simWorldFailure('temporary gate tsconfig filenames are not gitignored', ignoreCheck.stdout + ignoreCheck.stderr);
      }

      return { ok: true };
      } finally {
        if (prevRedactions === undefined) delete process.env.ELANOUS_EXPORT_REDACTIONS;
        else process.env.ELANOUS_EXPORT_REDACTIONS = prevRedactions;
      }
    },
  },
];
