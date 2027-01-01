// GOAL-REMEASURE-MAIN-RED-GH-GOVERNOR-HEAVY-READERS-PROOF — Re-measure MAIN-RED-GH-GOVERNOR-HEAVY-READERS through real entrances
// Exercises open-pr-pages.ts, gh-cli.ts (readIssueCommentRows), and land-graph-cli.ts (readLandTickSnapshot, landReadDeps)
// against fake git/gh devices in ctx.universeRoot, and verifies the heavy-reader door invariants.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { landReadDeps, readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { readIssueCommentRows } from '../../../git-fs/gh-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { ledgerPath } from '../../../kit/gh-governor/index.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { readAllOpenPrs } from '../../../kit/work-pull/open-pr-pages.js';
import { liveLandedReadPolicy } from '../../../land-graph/landed-local.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR_VIEW_RE = /['"]pr['"]\s*,\s*['"]view['"]/g;
const NAMED_PR_VIEW_READERS: readonly (readonly [RegExp, RegExp])[] = [
  [/export function landedPrFromGh\(/g, /\n\}\n/],
  [/function reviewGatePrFromGh\(/g, /\n\}\n/],         // the read of landedPrFromGh, taken out so that the review gate names a landed PR too (#53406)
  [/export function readFreshLandBody\(/g, /\n\}\n/],   // one PR at its last check before the merge: the shared list can be older than its text (#53867)
  [/const readPr = deps\.readPr \?\? /g, /;\s*\n/],
  [/const viewRebuildPr = /g, /;\s*\n/],
  [/const viewStackBase = /g, /;\s*\n/],
  [/const viewBeforeClose = /g, /;\s*\n/],
  [/closedPr: async \(n: number\) => \{/g, /\n\s*\},\n/],
];

function unnamedPrViews(src: string): number[] {
  const spans = NAMED_PR_VIEW_READERS.flatMap(([open, close]) => [...src.matchAll(open)].map(m => {
    const from = m.index!;
    const stop = src.slice(from).search(close);
    return [from, stop < 0 ? src.length : from + stop] as const;
  }));
  return [...src.matchAll(PR_VIEW_RE)].map(m => m.index!).filter(at => !spans.some(([a, b]) => at >= a && at <= b));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-REMEASURE-MAIN-RED-GH-GOVERNOR-HEAVY-READERS-PROOF',
    title: 'Measure MAIN-RED-GH-GOVERNOR-HEAVY-READERS through real heavy-reader entrances',
    async run(ctx) {
      const universe = mkdtempSync(join(ctx.universeRoot, 'heavy-readers-'));
      const repoRoot = join(universe, 'repo');
      const stateRoot = join(universe, 'state');
      const ghLog = join(universe, 'gh-calls.log');
      const fakeGh = join(universe, 'fake-gh');
      mkdirSync(repoRoot, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });

      const git = (...args: string[]) => {
        const r = runGitCommand(repoRoot, args);
        if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
        return r.stdout.trim();
      };

      const { readsPerRun: limit } = liveLandedReadPolicy();
      const openPr = 101;
      const mergedPr = openPr + limit + 1;
      const closedPrNum = mergedPr + 50;

      git('init', '-q');
      git('-c', 'user.name=OP', '-c', 'user.email=op@example.invalid', 'commit', '--allow-empty', '-qm', `repair (#${mergedPr})`);
      const headSha = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', headSha);

      const slug = 'o/n';
      const target = { root: repoRoot, slug };
      const snapFile = snapshotPath(stateRoot, { cwd: repoRoot, slug });
      mkdirSync(dirname(snapFile), { recursive: true });
      const now = Date.now();
      writeFileSync(snapFile, JSON.stringify({
        v: 1,
        fetchedAt: now,
        prs: [{
          number: openPr,
          title: 'Open PR from snapshot',
          body: 'body',
          headRefName: 'feat/open-101',
          headRefOid: headSha,
          baseRefName: 'main',
          isDraft: false,
          mergeable: 'MERGEABLE',
          author: { login: 'writer' },
          labels: [],
          files: [{ path: 'src/example.ts' }],
        }],
      }));

      // Fake external `gh` binary: logs args + ELN_GH_DOOR, returns paged comments or secondary-limit 403.
      writeFileSync(fakeGh, [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        `printf '%s|%s\\n' "\${ELN_GH_DOOR:-0}" "$*" >> ${JSON.stringify(ghLog)}`,
        'if [[ "$*" == *"issues/42/comments"* ]]; then',
        '  printf \'[[{"id":1,"body":"page-1"}],[{"id":2,"body":"page-2"}]]\\n\'',
        '  exit 0',
        'fi',
        'if [[ "$*" == *"issues/43/comments"* ]]; then',
        '  printf \'HTTP 403: You have exceeded a secondary rate limit. Please wait a few minutes before you try again.\\n\' >&2',
        '  exit 1',
        'fi',
        'if [[ "$*" == *"issues/44/comments"* ]]; then',
        '  printf \'[[{"id":99,"body":"should-not-run"}]]\\n\'',
        '  exit 0',
        'fi',
        'exit 1',
      ].join('\n'));
      chmodSync(fakeGh, 0o755);

      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevSeat = process.env.ELANOUS_SEAT;
      process.env.ELANOUS_STATE_DIR = stateRoot;
      process.env.ELANOUS_SEAT = 'OP';
      try {
        // 1. Open-PR heavy readers read from the shared snapshot with 0 gh spawns.
        const tickSnap = readLandTickSnapshot(stateRoot, {}, target, { cachedOnly: true, now: () => now });
        const openRows = readAllOpenPrs({ cwd: repoRoot, args: ['--repo', slug] }) as Array<{ number?: number }>;
        ctx.recorder.event('heavy-readers.open-snapshot', {
          tickCount: tickSnap.prs.length,
          tickFirst: tickSnap.prs[0]?.number,
          openCount: openRows.length,
          openFirst: openRows[0]?.number,
        });
        if (tickSnap.prs.length !== 1 || tickSnap.prs[0]?.number !== openPr || openRows.length !== 1 || openRows[0]?.number !== openPr) {
          return simWorldFailure(`open-PR snapshot readers did not return #${openPr}: tick=${tickSnap.prs.length}, open=${openRows.length}`);
        }
        if (existsSync(ghLog)) {
          return simWorldFailure(`open-PR snapshot readers spawned gh unexpectedly: ${readFileSync(ghLog, 'utf8')}`);
        }

        // 2. readIssueCommentRows goes through the governed gh door and respects cooldown.
        const comments = readIssueCommentRows(slug, 42, { bin: fakeGh, cwd: repoRoot }) as Array<{ id: number; body: string }>;
        const logAfterOk = existsSync(ghLog) ? readFileSync(ghLog, 'utf8').trim().split('\n') : [];
        if (comments.length !== 2 || comments[0]?.body !== 'page-1' || comments[1]?.body !== 'page-2') {
          return simWorldFailure(`readIssueCommentRows failed to flatten pages: ${JSON.stringify(comments)}`);
        }
        if (logAfterOk.length !== 1 || !logAfterOk[0]?.startsWith('1|api --paginate --slurp repos/o/n/issues/42/comments?per_page=100')) {
          return simWorldFailure(`readIssueCommentRows did not go through ELANOUS_GH_DOOR: ${JSON.stringify(logAfterOk)}`);
        }
        const ledFile = ledgerPath(stateRoot, Date.now());
        const ledRows = existsSync(ledFile) ? readFileSync(ledFile, 'utf8').trim().split('\n').filter(Boolean) : [];
        if (ledRows.length < 1) {
          return simWorldFailure('gh-governor ledger did not record the governed readIssueCommentRows call');
        }

        // Trigger secondary limit on #43, then verify #44 is refused by cooldown without spawning gh.
        let limitErr = '';
        try { readIssueCommentRows(slug, 43, { bin: fakeGh, cwd: repoRoot }); } catch (e) { limitErr = String(e); }
        let cooldownErr = '';
        try { readIssueCommentRows(slug, 44, { bin: fakeGh, cwd: repoRoot }); } catch (e) { cooldownErr = String(e); }
        const logAfterCooldown = readFileSync(ghLog, 'utf8').trim().split('\n');
        ctx.recorder.event('heavy-readers.comments-governor', {
          comments: comments.length,
          limitErr,
          cooldownErr,
          ghSpawns: logAfterCooldown.length,
        });
        if (!limitErr.includes('exit 1') || !cooldownErr.includes('exit 75 (cooldown)') || logAfterCooldown.length !== 2) {
          return simWorldFailure(`cooldown refusal failed: limitErr=${limitErr}, cooldownErr=${cooldownErr}, spawns=${logAfterCooldown.length}`);
        }
      } finally {
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevSeat === undefined) delete process.env.ELANOUS_SEAT;
        else process.env.ELANOUS_SEAT = prevSeat;
      }

      // 3. landReadDeps respects local main/snapshot reads, cache, closedPr, and per-run gh budget.
      const calls: Array<{ cmd: string; num: number }> = [];
      const makeDeps = () => landReadDeps(target, repoRoot, stateRoot, { writer: 'OP' }, args => {
        const num = Number(args[2]);
        calls.push({ cmd: `${args[0]} ${args[1]}`, num });
        if (num === closedPrNum) return { number: num, state: 'CLOSED' };
        return {
          number: num,
          state: 'MERGED',
          mergeCommit: { oid: headSha },
          headRefOid: headSha,
          baseRefName: 'main',
          title: 'repair',
          isDraft: false,
          author: { login: 'writer' },
          files: [{ path: snapFile }],
        };
      }, () => headSha);

      const first = makeDeps();
      const repair = await first.repairReconcile!.prStatus!(mergedPr);
      const fromSnap = await first.landedPr(openPr);
      const closedOpen = await first.closedPr(openPr);
      const localCalls = calls.length;
      const facts = await first.landedPr(mergedPr);
      const repeat = await first.landedPr(mergedPr);
      const older = Array.from({ length: limit }, (_, i) => openPr + i + 1);
      const olderAnswers = [];
      for (const n of older) olderAnswers.push((await first.landedPr(n))?.number ?? null);
      const closedAfterBudget = await first.closedPr(closedPrNum);
      const stats = first.landedReadStats();

      const second = makeDeps();
      const cached = await second.landedPr(mergedPr);
      const restartCalls = calls.length - limit;
      const closedReal = await second.closedPr(closedPrNum);

      ctx.recorder.event('heavy-readers.land-deps', {
        repair,
        localCalls,
        stats,
        olderAnswers,
        closedOpen,
        closedAfterBudget,
        closedReal,
        restartCalls,
      });
      const landOk = repair?.state === 'MERGED' && fromSnap === null && closedOpen === false && localCalls === 0 &&
        stats.localOpen === 1 && stats.cache === 1 && facts?.mergeSha === headSha && repeat?.number === mergedPr &&
        cached?.author === 'OP' && stats.gh === limit && stats.budget === 2 &&
        olderAnswers.every((n, i) => n === (i === limit - 1 ? null : older[i])) &&
        closedAfterBudget === false && restartCalls === 0 && closedReal === true;
      if (!landOk) {
        return simWorldFailure(`landReadDeps check failed: stats=${JSON.stringify(stats)}, closedReal=${closedReal}`);
      }

      // 4. Heavy-reader door invariants on source files: no direct gh spawn, no --paginate, pr view only in named readers.
      const repo = resolve(import.meta.dir, '../../../..');
      for (const rel of ['src/kit/work-pull/open-pr-pages.ts', 'src/cli/land-graph-cli.ts']) {
        const src = readFileSync(join(repo, rel), 'utf8');
        if (src.match(/spawnSync\(\s*(gh\(\)|'gh'|"gh")/g) || src.includes('--paginate')) {
          return simWorldFailure(`${rel} bypasses the governed gh door (direct spawnSync or --paginate)`);
        }
      }
      const landSrc = readFileSync(join(repo, 'src/cli/land-graph-cli.ts'), 'utf8');
      const roguePrViews = unnamedPrViews(landSrc);
      ctx.recorder.event('heavy-readers.source-ratchet', { roguePrViews });
      if (roguePrViews.length > 0) {
        return simWorldFailure(`land-graph-cli.ts has unnamed pr view call(s) at offsets ${roguePrViews.join(', ')}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: calls.length });
      return { ok: true };
    },
  },
];
