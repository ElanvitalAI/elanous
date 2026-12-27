// CLASH-LINE-SEES-THE-SHARED-LIST — 12-26 10:13: a new build threw away what the shared list says about each PR and main and measured 1,199 heads anew
// for twenty seconds. One clash of 551 was seen, and the line of clashes stood still. Real: the shared list with its marks, the landing reader and the shipped
// policy. Synthetic: GitHub (it gives the list and refuses every other question), git and the clock.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, snapshotPath, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { eligibleMove } from '../../../land-graph/smart-merge/head-move.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ALL = 1_200, CLASHES = 550, PRS = 'refs/remotes/origin/pr', MAIN = 'b'.repeat(40), OLD = 'a'.repeat(40);
const sha = (n: number, turn = 0) => (turn * 100_000 + n).toString(16).padStart(40, '0');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-LINE-SEES-THE-SHARED-LIST', title: 'The line of clashes sees every clash of the shared list, and only the refresh of the list measures',
  async run(ctx) {
    const root = join(ctx.universeRoot, `line-${ctx.seed}`), repo = join(root, 'repo'); mkdirSync(join(root, 'gh-governor'), { recursive: true }); mkdirSync(repo, { recursive: true });
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(resolve(import.meta.dir, '../../../..')), 'utf8'));
    const target = { root: repo, slug: 'sim/line' }, heads = new Map(Array.from({ length: ALL }, (_, i) => [i + 1, sha(i + 1)] as const));
    let now = Date.parse('2026-12-26T01:13:00Z'), offline = false, fetches = 0, main = MAIN; const measured: number[] = [];
    const marks = Object.fromEntries([...heads].map(([n, h]) => [`${n}@${h}`, { mergeable: n <= CLASHES ? 'CONFLICTING' : 'MERGEABLE', at: now, tried: now, main: OLD }]));
    writeFileSync(`${snapshotPath(root, { slug: target.slug, cwd: repo })}.marks`, JSON.stringify(marks));
    // Main moved since and changed a file of 2 and of 1000. Three heads moved: 1 clashed and is clean now, 900 was clean and clashes now, 901 stays clean.
    for (const n of [1, 900, 901]) heads.set(n, sha(n, 1));
    const sync = () => writeFileSync(localGitLatestPath(root, target), JSON.stringify({ v: 1, slug: target.slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: PRS,
      prHeads: Object.fromEntries(heads), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, refreshes: 1, failures: 0 }));
    sync();
    const git: LocalGitRunner = (_repo, args) => {
      if (args.includes('fetch')) fetches++;
      if (offline) return { status: 1, stdout: '', stderr: 'offline' };
      if (args[0] === 'for-each-ref') return { status: 0, stderr: '', stdout: [...heads].map(([n, h]) => `${h} ${PRS}/${n}`).join('\n') };
      if (args[0] === 'rev-parse') { const n = Number(/\/pr\/(\d+)/.exec(String(args.at(-1)))?.[1]); return { status: 0, stderr: '', stdout: heads.get(n) ?? main }; }
      if (args[0] === 'diff') return { status: 0, stdout: 'src/f2.ts\nsrc/f1000.ts\nsrc/other.ts\n', stderr: '' }; // what main changed since the marks were made
      if (args[0] !== 'merge-tree') return { status: 0, stdout: '', stderr: '' };
      const n = [...heads].find(([, h]) => h === args.at(-1))![0]; measured.push(n); Bun.sleepSync(25); // a real merge takes longer: all of them pass the time of one turn
      return n === 900 || (n !== 1 && n <= CLASHES) ? { status: 1, stdout: `${sha(n)}\nsrc/a.ts\n`, stderr: '' } : { status: 0, stdout: `${sha(n)}\n`, stderr: '' };
    };
    const run = (args: string[]) => args[0] === 'pr' ? { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify([...heads].map(([number, headRefOid]) => ({ number, headRefOid, headRefName: `b${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `PR ${number}`, files: [{ path: `src/f${number}.ts` }] }))) }
      : { ok: false, exitCode: 1, stdout: '', stderr: 'timeout' };
    const line = (copyMaxAgeSec?: number) => { const { prs } = readLandTickSnapshot(root, {}, target, { now: () => now, git, run, ...(copyMaxAgeSec === undefined ? {} : { copyMaxAgeSec }) }); return { prs, seen: prs.filter(p => eligibleMove(p)).map(p => p.number) }; };
    try {
      const first = line(), asked = [...new Set(measured)].sort((a, b) => a - b);
      assert.equal(first.prs.length, ALL);
      assert.equal(first.seen.length, CLASHES, 'the line does not see every clash of the list');
      assert.deepEqual([first.seen.includes(1), first.seen.includes(900), first.seen.includes(901)], [false, true, false], 'a head that moved kept the old word');
      assert.deepEqual(asked, [1, 2, 900, 901, 1000], 'other heads than the moved ones and those whose files main changed were measured');
      // Main moves again and the list stays: nobody tests a merge, an old clash still is one, and no «clean» of the older main is claimed.
      const count = measured.length; main = 'c'.repeat(40); sync(); const later = line();
      assert.deepEqual([later.seen.length, later.prs.filter(p => p.mergeableNow).length, measured.length - count], [CLASHES, 0, 0], 'a reader tested merges or claimed an answer of another main');
      // The train takes the list, the refs and the answers as they are, though a sync is due.
      now += 200_000; const before = [fetches, measured.length], train = line(600);
      assert.equal(train.prs.length, ALL); assert.deepEqual([fetches, measured.length], before, 'a look of the train fetched or merged');
      // The next list, with GitHub and git away: an old clash still is one, and «clean» is not claimed.
      now += (policy.snapshot.ttlSec + 60) * 1_000; offline = true; line(); now += (policy.snapshot.ttlSec + 60) * 1_000; const away = line(); // twice: the answers that were kept through the first still name their main
      assert.equal(away.seen.length, CLASHES, 'a failed sync emptied the line'); assert.equal(away.prs.filter(p => p.mergeableNow).length, 0, 'clean was claimed without a sync');
      ctx.recorder.event('clash-line', { open: ALL, seen: first.seen.length, measured: asked.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(`${String(e).slice(0, 300)} got ${JSON.stringify((e as { actual?: unknown }).actual)?.slice(0, 300)}`); }
  },
}];
