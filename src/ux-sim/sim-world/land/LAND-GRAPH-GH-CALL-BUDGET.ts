import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { landReadDeps } from '../../../cli/land-graph-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { liveLandedReadPolicy } from '../../../land-graph/landed-local.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GRAPH-GH-CALL-BUDGET',
  title: 'Land reads respect the per-run gh budget and reconcile installed squashes locally',
  async run(ctx) {
    const { readsPerRun: limit } = liveLandedReadPolicy();
    const root = mkdtempSync(join(ctx.universeRoot, 'land-'));
    const git = (...args: string[]) => {
      const r = runGitCommand(root, args);
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    // Older numbers fall outside the local history. Only the snapshot can rule out the open one.
    const open = 1;
    const merged = open + limit + 1;
    git('init', '-q');
    git('-c', 'user.name=OP', '-c', 'user.email=op@example.invalid', 'commit', '--allow-empty', '-qm', `repair (#${merged})`);
    const sha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', sha);
    const target = { root, slug: null };
    const file = snapshotPath(root, { cwd: root, slug: null });
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, fetchedAt: Date.now(), prs: [{ number: open }] }));

    const calls: number[] = [];
    const run = () => landReadDeps(target, root, root, { writer: 'OP' }, args => {
      const number = Number(args[2]);
      calls.push(number);
      return { number, state: 'MERGED', mergeCommit: { oid: sha }, headRefOid: sha, baseRefName: 'main',
        title: 'repair', isDraft: false, author: { login: 'writer' }, files: [{ path: file }] };
    }, () => sha);
    const first = run();
    const repair = await first.repairReconcile!.prStatus!(merged);
    const fromSnapshot = await first.landedPr(open);
    const absent = await first.landedPr(merged + 1);
    const localCalls = calls.length;
    const facts = await first.landedPr(merged);
    const repeat = await first.landedPr(merged);
    const older = Array.from({ length: limit }, (_, i) => open + i + 1);
    const answers = [];
    for (const n of older) answers.push((await first.landedPr(n))?.number ?? null);
    const stats = first.landedReadStats();
    const spent = calls.slice();
    const next = run();
    const cached = await next.landedPr(merged);
    const restartCalls = calls.length - spent.length;
    const deferred = older.at(-1)!;
    const retry = await next.landedPr(deferred);
    const observed = { repair, localCalls, spent, stats, answers, restartCalls, calls, retry: retry?.number };
    ctx.recorder.event('land.gh.budget', observed);
    const ok = repair?.state === 'MERGED' && !fromSnapshot && !absent && localCalls === 0 &&
      stats.localOpen === 1 && stats.localNotOnMain === 1 && stats.cache === 1 &&
      facts?.mergeSha === sha && repeat?.number === merged && cached?.files[0] === file && cached.author === 'OP' &&
      spent.length === limit && spent[0] === merged && stats.gh === limit && stats.budget === 1 &&
      answers.every((n, i) => n === (i === limit - 1 ? null : older[i])) &&
      restartCalls === 0 && retry?.number === deferred && calls.length === limit + 1;
    return ok ? { ok: true } : { ok: false, reason: 'land local reads, cache or gh budget diverged', diff: JSON.stringify(observed) };
  },
}];
