import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../../git-fs/smart-run.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../../judge-butler/collector.js';
import { judgeCell, type CellIn } from '../../../judge-butler/done-when.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { collectLocalFacts, type LocalFactsDeps } from '../../../kit/pr-facts/local-batch.js';
import { readMetaPr } from '../../../kit/pr-facts/meta-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function initRepo(root: string) {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Scene');
  git('config', 'user.email', 'scene@example.invalid');

  // Root commit (no parent -> unreadable parent case)
  writeFileSync(join(repo, 'root.txt'), 'root\n');
  git('add', '.');
  git('commit', '-qm', 'root');
  const rootCommit = git('rev-parse', 'HEAD');

  // Old branch baseline: 419 unrelated files including sensitive paths (auth, secret, destroy)
  const oldFiles: string[] = [];
  mkdirSync(join(repo, 'src', 'auth'), { recursive: true });
  mkdirSync(join(repo, 'src', 'secret'), { recursive: true });
  mkdirSync(join(repo, 'src', 'old'), { recursive: true });
  writeFileSync(join(repo, 'src', 'secret', 'legacy-keys.ts'), 'export const legacy = 1;\n');
  oldFiles.push('src/secret/legacy-keys.ts');
  for (let i = 0; i < 418; i++) {
    const f = `src/old/f-${i}.ts`;
    writeFileSync(join(repo, f), `export const f${i} = ${i};\n`);
    oldFiles.push(f);
  }
  git('add', '.');
  git('commit', '-qm', 'main prior commits');

  // Case 1: Old-branch PR that only landed 4 ordinary files on main
  const landed4 = ['src/landed-1.ts', 'src/landed-2.ts', 'src/landed-3.ts', 'src/landed-4.ts'];
  for (const f of landed4) writeFileSync(join(repo, f), `export const x = '${f}';\n`);
  git('add', '.');
  git('commit', '-qm', 'land old-branch PR (#55352)');
  const oldBranchLanding = git('rev-parse', 'HEAD');

  // Case 2: Sensitive landing on main (authorization file)
  writeFileSync(join(repo, 'src', 'auth', 'login.ts'), 'export const login = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'land sensitive PR (#55353)');
  const sensitiveLanding = git('rev-parse', 'HEAD');

  // Case 4: Ordinary PR whose landing and PR-page file lists match
  const ord2 = ['src/ordinary-1.ts', 'src/ordinary-2.ts'];
  for (const f of ord2) writeFileSync(join(repo, f), `export const o = '${f}';\n`);
  git('add', '.');
  git('commit', '-qm', 'land ordinary PR (#55355)');
  const ordinaryLanding = git('rev-parse', 'HEAD');

  // Case 5: a PR of two commits, only the first one touches a guarded file, squashed onto main.
  git('switch', '-qc', 'two-commits');
  writeFileSync(join(repo, 'src', 'auth', 'session.ts'), 'export const session = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'guarded change');
  writeFileSync(join(repo, 'src', 'after.ts'), 'export const after = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'ordinary change');
  const twoCommitHead = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  git('merge', '-q', '--squash', 'two-commits');
  git('commit', '-qm', 'land two-commit PR (#55356)');
  const twoCommitLanding = git('rev-parse', 'HEAD');

  // Case 6: a guarded file moves to an ordinary name.
  mkdirSync(join(repo, 'src', 'plain'), { recursive: true });
  git('mv', 'src/auth/session.ts', 'src/plain/moved.ts');
  git('commit', '-qm', 'land moving PR (#55357)');
  const movedLanding = git('rev-parse', 'HEAD');

  git('update-ref', 'refs/remotes/origin/main', movedLanding);
  return { repo, git, rootCommit, oldFiles, landed4, oldBranchLanding, sensitiveLanding, ord2, ordinaryLanding, twoCommitHead, twoCommitLanding, movedLanding };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'JUDGE-READS-THE-FILES-THAT-LANDED',
    title: 'The judge reads the files that landed, not the file list of an old branch',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'judge-landing-files');
      mkdirSync(root, { recursive: true });
      const { repo, rootCommit, oldFiles, landed4, oldBranchLanding, sensitiveLanding, ord2, ordinaryLanding, twoCommitHead, twoCommitLanding, movedLanding } = initRepo(root);
      const baseGit = gitAt(repo, { timeoutMs: 30_000 });
      const gitCalls: string[] = [];
      const countedGit: GitRun = (args, opts) => {
        if (args[0] === 'diff' && args.includes('--name-only')) gitCalls.push(args.at(-1) ?? '');
        return baseGit(args, opts);
      };

      const home = butlerHome(root);
      mkdirSync(home, { recursive: true });
      const metaFile = join(home, 'pr-meta.json');
      const oldBranchPr = 55352;
      const sensitivePr = 55353;
      const unreadablePr = 55354;
      const ordinaryPr = 55355;
      const twoCommitPr = 55356;
      const movedPr = 55357;
      const unreadOrdinaryPr = 55358;

      const prPage423 = [...oldFiles, ...landed4];
      const sensitivePage = ['src/auth/login.ts'];
      const unreadablePage = ['src/secret/kept-from-pr-page.ts'];
      const ordinaryPage = [...ord2];

      const cell = (id: string, pr: number): CellIn => ({ id, status: 'yellow', evidence: `PR #${pr}` });
      const cells = [
        cell('OLD-BRANCH-CELL', oldBranchPr),
        cell('SENSITIVE-LANDING-CELL', sensitivePr),
        cell('UNREADABLE-LANDING-CELL', unreadablePr),
        cell('ORDINARY-CELL', ordinaryPr),
        cell('TWO-COMMIT-CELL', twoCommitPr),
        cell('MOVED-FILE-CELL', movedPr),
        cell('UNREAD-ORDINARY-CELL', unreadOrdinaryPr),
      ];
      const merged = new Map<number, string>([
        [oldBranchPr, oldBranchLanding],
        [sensitivePr, sensitiveLanding],
        [unreadablePr, rootCommit], // root commit has no parent -> unreadable landing^1
        [ordinaryPr, ordinaryLanding],
        [twoCommitPr, twoCommitLanding],
        [movedPr, movedLanding],
        [unreadOrdinaryPr, rootCommit],
      ]);

      const metaRows: Record<number, PrMeta> = {
        [oldBranchPr]: { head: oldBranchLanding, files: prPage423, title: 'OLD-BRANCH-CELL', body: '칸: OLD-BRANCH-CELL', headRef: 'old-branch', state: 'MERGED', changedFiles: prPage423.length },
        [sensitivePr]: { head: sensitiveLanding, files: sensitivePage, title: 'SENSITIVE-LANDING-CELL', body: '칸: SENSITIVE-LANDING-CELL', headRef: 'sens', state: 'MERGED', changedFiles: sensitivePage.length },
        [unreadablePr]: { head: rootCommit, files: unreadablePage, title: 'UNREADABLE-LANDING-CELL', body: '칸: UNREADABLE-LANDING-CELL', headRef: 'unreadable', state: 'MERGED', changedFiles: unreadablePage.length },
        [ordinaryPr]: { head: ordinaryLanding, files: ordinaryPage, title: 'ORDINARY-CELL', body: '칸: ORDINARY-CELL', headRef: 'ordinary', state: 'MERGED', changedFiles: ordinaryPage.length },
        // The PR page names only the last commit's file here, so only the landing itself can show the guarded one.
        [twoCommitPr]: { head: twoCommitHead, files: ['src/after.ts'], title: 'TWO-COMMIT-CELL', body: '칸: TWO-COMMIT-CELL', headRef: 'two-commits', state: 'MERGED', changedFiles: 1 },
        [movedPr]: { head: movedLanding, files: ['src/plain/moved.ts'], title: 'MOVED-FILE-CELL', body: '칸: MOVED-FILE-CELL', headRef: 'moved', state: 'MERGED', changedFiles: 1 },
        [unreadOrdinaryPr]: { head: rootCommit, files: ['src/plain.ts'], title: 'UNREAD-ORDINARY-CELL', body: '칸: UNREAD-ORDINARY-CELL', headRef: 'unread', state: 'MERGED', changedFiles: 1 },
      };

      // Seed pr-meta.json with the old 423-file list (no filesLanding) to prove stored facts refresh once.
      writeFileSync(metaFile, JSON.stringify({ [oldBranchPr]: metaRows[oldBranchPr] }));
      const cache = signingCache(root, () => 'land-1', () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'scene', inactiveRefreshTicks: 100 });

      // Seed sign-cache with an old cached row holding the 423 PR-page files (no filesLanding).
      const staleFacts = collectPrFacts([oldBranchPr], {
        merged,
        landedHead: () => oldBranchLanding,
        mergedHead: () => oldBranchLanding,
        prMeta: pr => metaRows[pr] ?? null,
        cells,
        receipt: (_pr, h) => ({ head: h, dir: 'r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
        security: () => [],
      }).get(oldBranchPr)!;
      cache.begin(oldBranchPr)(staleFacts, true);
      cache.flush(true);

      const sources = (): CollectorDeps => ({
        merged,
        landedHead: pr => metaRows[pr]?.head ?? null, // the PR's own last commit; `merged` holds the commit on main
        mergedHead: pr => metaRows[pr]?.head ?? null,
        mainReceiptGit: countedGit,
        cacheDir: home,
        signingCache: cache,
        cells,
        prMeta: pr => metaRows[pr] ?? null,
        receipt: (_pr, h) => ({ head: h, dir: 'r', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0 }),
        security: () => [],
      });

      // U1 + C1: Run through shipped live reader path (collectLocalFacts -> collectPrFacts -> signingCache).
      const localDeps: LocalFactsDeps = {
        store: fileDeskStore(join(root, 'gate-desk')),
        open: () => ({ cache, sources: sources() }),
        metaFile,
        repo,
        budgetMs: 60_000,
        restMax: 0,
        mirror: () => ({
          head: (pr: number) => merged.get(pr) ?? null,
          paths: () => null,
          ownChange: () => '',
          delta: () => null,
        }) as unknown as ReturnType<typeof judgeMirror>,
      };
      collectLocalFacts(localDeps, [oldBranchPr]);

      const storedMeta: Record<string, PrMeta | undefined> = { [oldBranchPr]: readMetaPr(metaFile, oldBranchPr) };
      if (storedMeta[String(oldBranchPr)]?.files?.length !== 4 || !landed4.every(f => storedMeta[String(oldBranchPr)]!.files!.includes(f))) {
        return simWorldFailure(`C1 old-branch pr-meta expected 4 landed files, got ${storedMeta[String(oldBranchPr)]?.files?.length}`, 'old-branch-meta-not-4');
      }

      // Second collectLocalFacts pass must NOT re-read git for the already-refreshed PR.
      const callsAfterFirst = gitCalls.filter(c => c === oldBranchLanding).length;
      collectLocalFacts(localDeps, [oldBranchPr]);
      const callsAfterSecond = gitCalls.filter(c => c === oldBranchLanding).length;
      if (callsAfterFirst !== 1 || callsAfterSecond !== 1) {
        return simWorldFailure(`C1 once-per-PR expected 1 git diff call for #${oldBranchPr}, got ${callsAfterFirst} then ${callsAfterSecond}`, 'not-once-per-pr');
      }

      // Collect every PR and judge every cell.
      const facts = collectPrFacts(merged.keys(), sources());
      const vOld = judgeCell(cells[0]!, facts);
      const vSens = judgeCell(cells[1]!, facts);
      const vUnread = judgeCell(cells[2]!, facts);
      const vOrd = judgeCell(cells[3]!, facts);
      const [vTwo, vMoved, vPlain] = cells.slice(4).map(c => judgeCell(c, facts));

      ctx.recorder.event('judge.round', {
        oldBranch: vOld.kind,
        sensitive: vSens.kind,
        unreadable: vUnread.kind,
        ordinary: vOrd.kind,
        twoCommits: vTwo!.kind,
        moved: vMoved!.kind,
        unreadOrdinary: vPlain!.kind,
      });

      if (vOld.kind !== 'sign') {
        return simWorldFailure(`C1 old-branch cell expected sign, got ${vOld.kind}: ${vOld.why}`, 'old-branch-not-ordinary');
      }
      if (vSens.kind !== 'security' || !vSens.hits.some(h => h.startsWith('auth:'))) {
        return simWorldFailure(`C1 sensitive landing expected security(auth), got ${vSens.kind}: ${vSens.why}`, 'sensitive-not-held');
      }
      if (vUnread.kind !== 'security' || !vUnread.why.includes(`#${unreadablePr}`) || !/unreadable/iu.test(vUnread.why)) {
        return simWorldFailure(`E1 unreadable landing expected security keeping PR-page list and naming #${unreadablePr} unreadable, got ${vUnread.kind}: ${vUnread.why}`, 'unreadable-not-kept');
      }
      if (facts.get(unreadablePr)?.files?.join(',') !== unreadablePage.join(',')) {
        return simWorldFailure(`E1 unreadable landing expected PR-page files kept, got ${JSON.stringify(facts.get(unreadablePr)?.files)}`, 'unreadable-files-lost');
      }
      if (vOrd.kind !== 'sign' || facts.get(ordinaryPr)?.files?.length !== 2) {
        return simWorldFailure(`C1 ordinary matching lists expected sign with 2 files, got ${vOrd.kind}: ${vOrd.why}`, 'ordinary-failed');
      }

      for (const [v, row, what] of [[vTwo!, twoCommitPr, 'src/auth/session.ts'], [vMoved!, movedPr, 'src/auth/session.ts']] as const) {
        if (v.kind !== 'security' || !facts.get(row)?.files?.includes(what)) {
          return simWorldFailure(`C1 #${row} expected ${what} to keep the cell for a person, got ${v.kind}: ${v.why} · files ${JSON.stringify(facts.get(row)?.files)}`, 'guarded-file-missed');
        }
      }
      if (vPlain!.kind !== 'security' || !/unreadable/iu.test(vPlain!.why)) {
        return simWorldFailure(`E1 an unreadable landing with an ordinary PR page expected a person, got ${vPlain!.kind}: ${vPlain!.why}`, 'unread-signed');
      }

      ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: gitCalls.length, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
