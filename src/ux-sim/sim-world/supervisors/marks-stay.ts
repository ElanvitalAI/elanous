// MARKS-STAY — 12-24: 0 of 1,432 open pull requests said whether they clash with main. A landing reader marks fifty of them, and the next refresh, by any
// reader, wrote the list without the marks, so the queue that joins a moved PR with main got one candidate in several hours (it had 279 an hour).
// Real: the shared list, its files and the shipped policy. Synthetic: GitHub's answers and the clock.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { localGitLatestPath, readOpenPrSnapshot, snapshotPath, type SnapshotDeps } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = { slug: 'sim/marks' }, sha = (n: number, turn = 0) => (turn * 100_000 + n).toString(16).padStart(40, '0');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MARKS-STAY', title: 'What a landing reader learned about a PR and main stays on the list, and the next one goes on with the PRs nobody asked about',
  async run(ctx) {
    const root = join(ctx.universeRoot, `marks-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(resolve(import.meta.dir, '../../../..')), 'utf8')), batch = policy.snapshot.mergeBatch, all = batch * 2 + 10;
    let now = Date.parse('2026-12-24T05:00:00Z'), say = (n: number): string => (n % 2 ? 'CONFLICTING' : 'MERGEABLE'), up = true; const heads = new Map(Array.from({ length: all }, (_, i) => [i + 1, sha(i + 1)])), asked: number[][] = [];
    const run: SnapshotDeps['run'] = args => {
      if (args[0] === 'pr') return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify([...heads].map(([number, headRefOid]) => ({ number, headRefOid, headRefName: `b${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `PR ${number}`, body: '', labels: [], files: [{ path: `src/f${number}.ts` }] }))) };
      const ns = [...args.join(' ').matchAll(/pullRequest\(number: (\d+)\)/g)].map(m => Number(m[1])); asked.push(ns);
      return up ? { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify({ data: { repository: Object.fromEntries(ns.map(n => [`p${n}`, { headRefOid: heads.get(n), mergeable: say(n) }])) } }) } : { ok: false, exitCode: 1, stdout: '', stderr: 'none' };
    };
    /** The refs synced here: none at first. PR 7 is not among them, a file of PR 8 is not here, every fifth clashes · `trees` = the PRs that were merged with main. */
    let stuck = false; const trees: number[] = [], line: number[] = [], mainFiles: Record<string, string> = {}; const PRS = 'refs/remotes/origin/pr';
    const git: NonNullable<SnapshotDeps['git']> = (_repo, args) => {
      if (args[0] === 'for-each-ref') return { status: 0, stderr: '', stdout: [...heads].filter(([n]) => n !== 7).map(([n, h]) => `${h} ${PRS}/${n}`).join('\n') };
      if (args[0] === 'diff') return { status: 0, stderr: '', stdout: mainFiles[`${args.at(-2)} ${args.at(-1)}`] ?? '' };
      const n = args[0] === 'merge-tree' ? [...heads].find(([, h]) => h === args.at(-1))?.[0] : undefined; if (!n) return { status: 1, stdout: '', stderr: 'none' };
      trees.push(n); if (n === 8 || stuck) return { status: 128, stdout: '', stderr: 'fatal: could not fetch a file of it' }; return { status: n % 5 ? 0 : 1, stdout: `${sha(n)}\n${n % 5 ? '' : 'src/a.ts\n'}`, stderr: '' };
    };
    /** One refresh, by a landing reader or by anyone else · how many rows say something, and how many of them clash. */
    const refresh = (landing: boolean, min = 2) => {
      now += min * 60_000; const prs = readOpenPrSnapshot(TARGET, { stateRoot: root, now: () => now, sleep: () => {}, policy, run, git, ...(landing ? { mergeHints: true, markFirst: () => new Set(line) } : {}) }).prs;
      return { marked: prs.filter(p => p.mergeable).length, clash: prs.filter(p => p.mergeable === 'CONFLICTING').length, of: (n: number) => prs.find(p => p.number === n)?.mergeable };
    };
    try {
      assert.equal(refresh(true).marked, batch);
      assert.equal(refresh(false).marked, batch, 'the marks went with a refresh of another reader');
      assert.equal(refresh(true).marked, batch * 2, 'the second fifty are not the next ones'); assert.equal(refresh(true).marked, all, 'the last ones were not reached');
      assert.equal(new Set(asked.slice(0, 2).flat()).size, batch * 2, 'one PR was asked twice before every PR was asked once');
      // A new head is another change: its mark goes at once, and it is asked before the ones that have one.
      heads.set(7, sha(7, 1)); const moved = refresh(false); assert.deepEqual([moved.marked, moved.of(7), moved.of(9)], [all - 1, undefined, 'CONFLICTING']);
      assert.equal(refresh(true).of(7), 'CONFLICTING'); assert.equal(asked.at(-1)![0], 7);
      // GitHub has not worked it out, or gives no answer: what was known stays, and the turn goes on to others.
      say = () => 'UNKNOWN'; const unknown = refresh(true); assert.deepEqual([unknown.marked, unknown.clash], [all, all / 2]); up = false; assert.equal(refresh(true).marked, all);
      assert.equal(asked.at(-1)!.filter(n => asked.at(-2)!.includes(n)).length, 0, 'the same ones were asked again at once');
      // Nobody reads them for a day: nothing is said. A torn file is no error.
      assert.equal(refresh(false, 1_440).marked, 0); up = true; say = () => 'MERGEABLE'; assert.equal(refresh(true).marked, batch); writeFileSync(`${snapshotPath(root, TARGET)}.marks`, '{"1@'); assert.equal(refresh(false).marked, 0); assert.equal(refresh(true).marked, batch);
      // GitHub knows of none; the refs that were synced here answer at once, the PR in the landing line first, and it is asked only about the head that is not here.
      const synced = (main: string) => writeFileSync(localGitLatestPath(root, TARGET), JSON.stringify({ v: 1, slug: TARGET.slug, repo: root, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: PRS, prHeads: Object.fromEntries(heads), lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, refreshes: 1, failures: 0 }));
      say = () => 'UNKNOWN'; line.push(30); heads.set(7, sha(7, 2)); synced(sha(1, 9)); asked.length = 0; const local = refresh(true);
      assert.deepEqual([local.of(5), local.of(6), local.of(7), local.of(8), local.marked, asked, trees[0], trees.length], ['CONFLICTING', 'MERGEABLE', undefined, undefined, all - 2, [[8, 7]], 30, all - 1]);
      // Main changed a file of two of them: those are merged again, and nobody else. A head that moved is merged; main as it was: nothing.
      trees.length = 0; mainFiles[`${sha(1, 9)} ${sha(2, 9)}`] = 'src/f12.ts\nsrc/f20.ts\nother.ts'; heads.set(6, sha(6, 1)); synced(sha(2, 9)); refresh(true); assert.deepEqual([...trees].sort((a, b) => a - b), [6, 12, 20]);
      trees.length = 0; assert.equal(refresh(true).marked, all - 2); assert.deepEqual([trees, asked.at(-1)], [[], [8, 7]]); now += 60 * 60_000; synced(sha(2, 9)); refresh(true); assert.deepEqual(trees, [8]);
      // Main moves on and git has no time for the merge: «clean» is not known until it is merged again, an old clash still is one.
      mainFiles[`${sha(2, 9)} ${sha(3, 9)}`] = 'src/f12.ts\nsrc/f20.ts'; stuck = true; synced(sha(3, 9)); const old = refresh(true); assert.deepEqual([old.of(12), old.of(20), old.of(13)], [undefined, 'CONFLICTING', 'MERGEABLE'], 'a clean mark that is out of date is still handed out');
      assert.equal(refresh(false).of(12), undefined); stuck = false; now += 60 * 60_000; synced(sha(3, 9)); assert.equal(refresh(true).of(12), 'MERGEABLE');
      ctx.recorder.event('marks', { asked: asked.length });
      return { ok: true };
    } catch (e) { return simWorldFailure(`${String(e).slice(0, 300)} got ${JSON.stringify((e as { actual?: unknown }).actual)}`); }
  },
}];
