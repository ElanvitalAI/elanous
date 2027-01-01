// On most spots a body's copy comes from a mirror folder on the same server. No such copy ever went, whatever HQ held (01-01: 35 on three short spots).
// Real: git, the shipped clean-up with its list, its hour and its ledger. Made up: the clock, and what HQ said it holds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { readRemovedFoldersLedger, removedFoldersLedgerPath } from '../../../kit/reap/removed-commit-ledger.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const HOUR = 3_600_000;   // not-policy: an hour in ms

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-BODY-FROM-A-MIRROR-GOES',
  title: "An ended body's folder from a mirror goes once headquarters holds its commit",
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), mirror = join(home, 'mirror/source.git'), repo = join(home, 'source'), state = join(home, 'state'), hands = join(home, 'hands');
    mkdirSync(join(home, 'mirror'), { recursive: true }); mkdirSync(hands, { recursive: true });
    git(home, 'init', '-q', '--bare', '-b', 'main', mirror); git(home, 'clone', '-q', mirror, repo);
    const built = 'apps/desktop/dist/repo/config/server.pem';
    mkdirSync(join(repo, 'config'), { recursive: true });
    writeFileSync(join(repo, '.gitignore'), 'dist/\nresult.csv\n'); writeFileSync(join(repo, 'work'), 'base\n'); writeFileSync(join(repo, 'config/server.pem'), 'made-up example\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base'); git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main'); git(repo, 'fetch', '-q', 'origin');
    /** One ended body with a commit of its own. */
    const make = (name: string): { tree: string; commit: string } => {
      const batch = join(home, 'fleet-work', `fc-${name}`), tree = join(batch, 'tree');
      mkdirSync(batch, { recursive: true }); git(repo, 'worktree', 'add', '-qb', name, tree);
      writeFileSync(join(tree, 'work'), `${name}\n`); git(tree, 'commit', '-qam', name);
      writeFileSync(join(batch, 'launch.pid'), '999999999\n');
      return { tree, commit: git(tree, 'rev-parse', 'HEAD') };
    };
    const put = (tree: string, rel: string, text: string) => { mkdirSync(join(tree, rel, '..'), { recursive: true }); writeFileSync(join(tree, rel), text); };
    const goes = make('goes'), waits = make('waits'), unsaved = make('unsaved'), ignored = make('ignored'), merge = make('merge'), key = make('key'), recent = make('recent');
    put(goes.tree, built, 'made-up example\n');            // the built app carries a copy of the tracked file, byte for byte
    put(unsaved.tree, 'new.ts', 'nobody else has it\n');
    put(ignored.tree, 'result.csv', 'a result\n');
    put(key.tree, built, 'another content\n');
    git(repo, 'switch', '-qc', 'other'); writeFileSync(join(repo, 'work'), 'other\n'); git(repo, 'commit', '-qam', 'other');
    assert.throws(() => git(merge.tree, 'merge', 'other')); git(merge.tree, 'checkout', '--ours', 'work'); git(merge.tree, 'add', 'work');
    assert.equal(git(merge.tree, 'status', '--porcelain'), '', 'only the unfinished merge keeps this one');

    const start = Date.now() + 10 * HOUR, policy = loadHandWtAgePolicy(), commits = (list: { commit: string }[]) => new Set(list.map(x => x.commit));
    const young = new Date(start); utimesSync(join(recent.tree, 'work'), young, young);
    let hq = new Set<string>();
    const pass = (minutes: number, apply = true) => {
      const now = new Date(start + minutes * 60_000), list = openDeletionList(join(state, 'list.json'), now, policy.listedForMin);
      const receipt = runHandWtAge({ root: hands, homeDir: home, stateRoot: state, apply, policy, list },
        { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 100_000, busyPaths: () => [], hqHost: () => null, heldAtHq: (_root, commit) => hq.has(commit) });
      if (apply) list.save();
      return receipt;
    };
    // HQ said nothing yet: all stay, as before, and none is named.
    assert.deepEqual([pass(0).removed, pass(policy.listedForMin + 1).removed], [[], []]);
    hq = commits([goes, unsaved, ignored, merge, key, recent]);
    const named = pass(100); assert.deepEqual(named.removed, [], 'the first pass that may only names it');
    const done = pass(100 + policy.listedForMin + 1);
    assert.deepEqual(done.removed, [goes.tree]); assert.equal(existsSync(goes.tree), false);
    assert.deepEqual(done.kept, { 'origin-unasked': 1, 'fleet-checkout-dirty': 1, 'ignored-files': 1, 'fleet-merge-unfinished': 1, 'login or key file': 1, recent: 1 });
    for (const { tree } of [waits, unsaved, ignored, merge, key, recent]) assert.ok(existsSync(join(tree, 'work')), tree);
    assert.deepEqual(readRemovedFoldersLedger(removedFoldersLedgerPath(state)).map(r => [r.folder, r.commit, r.where, r.status]).at(-1), [goes.tree, goes.commit, `hq:${goes.commit}`, 'removed']);
    assert.equal(git(repo, 'cat-file', '-t', goes.commit), 'commit');
    ctx.recorder.event('fleet.mirror-folder', { removed: done.removed, kept: done.kept });
    return { ok: true };
  },
}];
