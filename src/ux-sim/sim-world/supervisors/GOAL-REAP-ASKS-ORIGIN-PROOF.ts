// REAP-ASKS-ORIGIN — 12-22: on the worker whose disk was full, git's saved copies of the remote branches said 88 finished folders were pushed.
// Origin itself had 20 on a branch, 42 on a pull request and 20 nowhere. The cleaner judged by the saved copies.
// Real: git, origin as a bare repository, clones and a linked tree, the host pass that removes. Stand-ins: the clock, free space, busy paths.
import { deepStrictEqual, equal } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REAP-ASKS-ORIGIN-PROOF',
  title: 'The cleaner asks origin whether work is saved, and keeps what origin does not have',
  async run(ctx) {
    const base = mkdtempSync(join(tmpdir(), 'reap-origin-')), origin = join(base, 'origin.git'), home = join(base, 'home'), hands = join(home, 'hands'), seat = join(hands, 'TC', 'worktrees');
    mkdirSync(seat, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=sim@elanous.local', '-c', 'user.name=SimKit', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    git(base, 'init', '-q', '--bare', origin);
    const src = join(base, 'src'); git(base, 'clone', '-q', origin, src);
    const commit = (cwd: string, text: string) => { writeFileSync(join(cwd, 'work.txt'), text); git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', text); };
    commit(src, 'base'); git(src, 'push', '-q', 'origin', 'HEAD:main');
    const clone = (dir: string, branch: string | null) => { git(base, 'clone', '-q', origin, dir); if (branch) { git(dir, 'switch', '-q', '-c', branch); commit(dir, branch); } return dir; };
    const push = (dir: string, branch: string) => git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    const onBranch = clone(join(seat, 'on-branch'), 'a'); push(onBranch, 'a');
    // C1 the saved copy says «pushed», but the branch is gone from origin and no pull request holds it
    const gone = clone(join(seat, 'branch-gone'), 'b'); push(gone, 'b'); git(origin, 'update-ref', '-d', 'refs/heads/b');
    // the branch is gone too, and its pull request still holds the commit
    const onPr = clone(join(seat, 'on-pull-request'), 'c'); push(onPr, 'c'); git(origin, 'update-ref', 'refs/pull/7/head', 'c'); git(origin, 'update-ref', '-d', 'refs/heads/c');
    // E1 nothing of its own, and main moved on since: part of main
    const atMain = clone(join(seat, 'at-old-main'), null); commit(src, 'next'); git(src, 'push', '-q', 'origin', 'HEAD:main');
    // E2 a stash under another stash
    const stashed = clone(join(seat, 'two-stashes'), null);
    for (const text of ['one', 'two']) { writeFileSync(join(stashed, 'work.txt'), text); git(stashed, 'stash', 'push', '-q'); }
    // E3 two linked trees: their branches stay in the shared repository, which is lost with the host. One is at origin, the other only here.
    const linked = join(seat, 'linked'); git(src, 'worktree', 'add', '-q', '-b', 'd', linked); commit(linked, 'd');
    const linkedSaved = join(seat, 'linked-saved'); git(src, 'worktree', 'add', '-q', '-b', 'h', linkedSaved, 'HEAD~1'); commit(linkedSaved, 'h'); push(linkedSaved, 'h');
    // C2 a finished batch: no edited file, one commit that was never pushed
    const batch = join(home, 'fleet-work', 'fc-1'); mkdirSync(batch, { recursive: true }); clone(join(batch, 'repo'), 'e');
    writeFileSync(join(batch, 'goals.json'), '{}'); writeFileSync(join(batch, 'batch.rc'), '0\n');

    const policy = loadHandWtAgePolicy(), day = 24 * 60 * 60_000;   // not-policy: unit conversion
    let asked = 0;
    const deps: HandWtAgeDeps = { ...liveHandWtAgeDeps, now: () => new Date(Date.now() + (policy.maxAgeDays + 1) * day), freeMb: () => 0, busyPaths: () => [],
      git: (args, cwd, timeoutMs) => { if (args[0] === 'ls-remote') { asked += 1; equal(timeoutMs, policy.originAskSec * 1_000); } return liveHandWtAgeDeps.git(args, cwd, timeoutMs); } };   // not-policy: seconds to ms
    const pass = () => runHandWtAge({ root: hands, homeDir: home, apply: true, policy }, deps);

    // C3 origin gives no answer: nothing that needs it is removed
    renameSync(origin, `${origin}.away`);
    const silent = pass();
    ctx.recorder.event('silent', { removed: silent.removed, kept: silent.kept });
    deepStrictEqual([silent.removed, silent.kept['origin-unasked']], [[], 8]);   // not-policy: five clones, two linked trees and the batch
    renameSync(`${origin}.away`, origin); asked = 0;

    // C4 two repositories whose origin is written «../../o.git»: the same words, another place. One has the commit, the other has not.
    const other = join(hands, 'MK', 'worktrees'); mkdirSync(other, { recursive: true });
    for (const seatDir of ['TC', 'MK']) git(base, 'clone', '-q', '--bare', origin, join(hands, seatDir, 'o.git'));
    const near = (dir: string) => { git(dir, 'remote', 'set-url', 'origin', '../../o.git'); return dir; };
    const twinSaved = near(clone(join(seat, 'twin'), 'f')); push(twinSaved, 'f');
    git(base, 'clone', '-q', twinSaved, join(other, 'twin')); const twinOnly = near(join(other, 'twin'));
    // C5 main was rewritten at origin: git's saved copy still says this commit is part of main
    const rewritten = join(other, 'main-rewritten'); git(base, 'clone', '-q', join(hands, 'MK', 'o.git'), rewritten); near(rewritten);
    const root = git(rewritten, 'commit-tree', 'HEAD^{tree}', '-m', 'new root'); push(rewritten, 'new-root'); git(rewritten, 'push', '-qf', 'origin', `${root}:refs/heads/main`);
    git(join(hands, 'MK', 'o.git'), 'update-ref', '-d', 'refs/heads/new-root'); git(rewritten, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); git(rewritten, 'update-ref', '-d', 'refs/remotes/origin/new-root');
    // C6 a finished batch with two checkouts: the first is saved, the second holds a commit nobody else has
    const pair = join(home, 'fleet-work', 'fc-2'); mkdirSync(pair, { recursive: true }); clone(join(pair, 'repo'), null); clone(join(pair, 'source'), 'g');
    writeFileSync(join(pair, 'goals.json'), '{}'); writeFileSync(join(pair, 'batch.rc'), '0\n');
    // C7 the top stash is at origin, and the log that names the one below it cannot be read
    const hidden = clone(join(seat, 'stash-log-gone'), null);
    for (const text of ['one', 'two']) { writeFileSync(join(hidden, 'work.txt'), text); git(hidden, 'stash', 'push', '-q'); }
    git(hidden, 'push', '-q', 'origin', 'refs/stash:refs/heads/stash-top'); rmSync(join(hidden, '.git', 'logs', 'refs', 'stash'));

    const done = pass();
    ctx.recorder.event('answered', { removed: done.removed, kept: done.kept });
    deepStrictEqual([...done.removed].sort(), [onBranch, onPr, atMain, twinSaved, linkedSaved].sort());
    deepStrictEqual([gone, linked, stashed, join(batch, 'repo'), twinOnly, rewritten, join(pair, 'source'), hidden].filter(d => !existsSync(d)), []);
    deepStrictEqual([done.kept['commits-only-here'], done.kept['origin-unasked']], [7, 1]);   // not-policy: the eight above
    deepStrictEqual([...done.onlyHere ?? []].sort(), [gone, linked, stashed, twinOnly, rewritten].sort());   // the two batches are counted, not named
    equal(asked, 3);   // not-policy: one listing per repository serves the whole pass
    // C8 origin lists its branches but does not hand over main: every folder that needs it stays, and main is asked for once
    commit(src, 'third'); git(src, 'push', '-q', 'origin', 'HEAD:main');
    const waits = ['w1', 'w2', 'w3'].map(name => { const dir = join(seat, name); git(src, 'worktree', 'add', '-q', '--detach', dir, 'HEAD~2'); return dir; });
    git(src, 'push', '-q', 'origin', '--delete', 'h');
    let fetches = 0;
    const stuck = runHandWtAge({ root: hands, homeDir: home, apply: true, policy }, { ...deps, git: (args, cwd, timeoutMs) => {
      if (args[0] === 'fetch') { fetches += 1; return { status: 1, stdout: '' }; }
      return args[0] === 'cat-file' ? { status: 1, stdout: '' } : deps.git(args, cwd, timeoutMs); } });
    ctx.recorder.event('main-not-handed-over', { fetches, removed: stuck.removed.length });
    deepStrictEqual([waits.filter(d => !existsSync(d)), fetches], [[], 2]);   // not-policy: one for each of the two origins asked, however many folders ask
    return { ok: true };
  },
}];
